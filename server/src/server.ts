import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import mongoose from "mongoose";
import swaggerJsdoc from "swagger-jsdoc";
import path from "path";
import favicon from "serve-favicon";
import { connectMongo } from "./services/mongoConnection";
import { requireMongoConnection } from "./middleware/mongoConnection";
import {
  isNeo4jConfigured,
  initGraphSchema,
  closeNeo4j,
} from "./services/neo4jClient";

dotenv.config();

if (!process.env.JWT_SECRET) {
  console.error(
    "Fatal: JWT_SECRET is not set. Refusing to start with an insecure default signing secret.",
  );
  process.exit(1);
}

const app = express();
const port = process.env.PORT || 5000;

// CORS first — runs before favicon, body parser, or anything else that might
// throw, so preflight always succeeds even on cold-start hiccups.
const corsOptions = {
  origin: "*", // Allow all origins
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: "*",
  exposedHeaders: ["Content-Type", "Authorization"],
  credentials: false,
  maxAge: 86400,
};

app.use(cors(corsOptions));
// Short-circuit every preflight with the cors middleware regardless of which
// path Express thinks it matched.
app.options("*", cors(corsOptions));

app.use(favicon(path.join(__dirname, "public", "favicon.ico")));
app.use((req, res, next) => {
  console.log(`${req.method} ${req.url}`);
  next();
});

app.use(express.json());

// ---------------------------------------------------------------------------
// MongoDB connection
// ---------------------------------------------------------------------------
const mongoConnectPromise = connectMongo();

mongoConnectPromise
  .then(() => console.log("MongoDB connected"))
  .catch((err) => console.error("MongoDB initial connection error:", err));

mongoose.connection.on("error", (err) => console.error("MongoDB error:", err));
mongoose.connection.on("disconnected", () =>
  console.warn("MongoDB disconnected — next database request will reconnect"),
);
mongoose.connection.on("reconnected", () => console.log("MongoDB reconnected"));

// Initialize Neo4j graph schema
if (isNeo4jConfigured()) {
  initGraphSchema()
    .then(() => console.log("Neo4j connected and schema ready"))
    .catch((err: Error) =>
      console.warn("Neo4j initialization warning:", err.message),
    );
}

// Swagger Options and Specification with Bearer Authentication
const swaggerOptions = {
  definition: {
    openapi: "3.0.0",
    info: {
      title: "Lumina AI Assistant API",
      version: "1.1.0",
      description:
        "API documentation for the Lumina AI Assistant application. Database-backed routes return HTTP 503 with a message when MongoDB is unavailable; a later request retries the connection.",
      contact: {
        name: "David Nguyen",
        url: "https://sonnguyenhoang.com/",
        email: "hoangson091104@gmail.com",
      },
      license: {
        name: "MIT License",
        url: "https://opensource.org/licenses/MIT",
      },
    },
    servers: [
      {
        url: process.env.VERCEL_URL
          ? `https://ai-assistant-chatbot-server.vercel.app`
          : `http://localhost:${port}`,
        description: "Server",
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
    },
    // Apply bearerAuth globally (optional)
    security: [
      {
        bearerAuth: [],
      },
    ],
  },
  apis: [
    "./src/routes/*.ts",
    "./src/routes/*.js",
    "./src/models/*.ts",
    "./src/models/*.js",
  ],
};

const swaggerSpec = swaggerJsdoc(swaggerOptions);
app.get("/api/swagger.json", (req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.send(swaggerSpec);
});
app.get("/docs", (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <title>Lumina AI Assistant API Docs</title>
      <link rel="stylesheet" type="text/css" href="https://unpkg.com/swagger-ui-dist/swagger-ui.css">
    </head>
    <body>
      <div id="swagger-ui"></div>
      <script src="https://unpkg.com/swagger-ui-dist/swagger-ui-bundle.js"></script>
      <script src="https://unpkg.com/swagger-ui-dist/swagger-ui-standalone-preset.js"></script>
      <script>
        window.onload = function() {
          SwaggerUIBundle({
            url: '/api/swagger.json',
            dom_id: '#swagger-ui',
            deepLinking: true,
            presets: [
              SwaggerUIBundle.presets.apis,
              SwaggerUIStandalonePreset
            ],
            layout: "StandaloneLayout"
          });
        }
      </script>
    </body>
    </html>
  `);
});
app.get("/", (req, res) => {
  res.redirect("/docs");
});

import authRoutes from "./routes/auth";
import conversationRoutes from "./routes/conversations";
import chatRoutes from "./routes/chat";
import guestRoutes from "./routes/guest";
import knowledgeRoutes from "./routes/knowledge";

app.use("/api/auth", authRoutes);
app.use("/api/conversations", requireMongoConnection, conversationRoutes);
app.use("/api/chat/auth", requireMongoConnection, chatRoutes);
app.use("/api/chat/guest", requireMongoConnection, guestRoutes);
app.use("/api/knowledge", requireMongoConnection, knowledgeRoutes);

/*
 * IMPORTANT:
 * Remove app.listen() when deploying to Vercel.
 * Vercel automatically handles starting the server.
 */
if (process.env.NODE_ENV !== "production") {
  app.listen(port, () => {
    console.log(`Server listening on port ${port}`);
  });
}

// Graceful shutdown
const shutdown = async (): Promise<void> => {
  console.log("Shutting down...");
  await closeNeo4j();
  await mongoose.disconnect();
  process.exit(0);
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

// Export the Express app as the default export for Vercel's serverless function.
export default app;
