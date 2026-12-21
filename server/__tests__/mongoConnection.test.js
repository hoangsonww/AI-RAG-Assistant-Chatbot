const express = require("express");
const request = require("supertest");

jest.mock("mongoose", () => ({
  connection: { readyState: 0 },
  connect: jest.fn(),
}));
jest.mock("dotenv", () => ({ config: jest.fn() }));
jest.mock("../src/models/User", () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock("../src/routes/passkey", () => require("express").Router());

const originalEnv = {
  MONGODB_URI: process.env.MONGODB_URI,
  NODE_ENV: process.env.NODE_ENV,
  JWT_SECRET: process.env.JWT_SECRET,
};

let mongoose;
let connectMongo;
let requireMongoConnection;

beforeEach(() => {
  jest.resetModules();
  process.env.MONGODB_URI = "mongodb://localhost:27017/connection-test";
  process.env.NODE_ENV = "test";
  mongoose = require("mongoose");
  ({ connectMongo } = require("../src/services/mongoConnection"));
  ({ requireMongoConnection } = require("../src/middleware/mongoConnection"));
});

afterEach(() => {
  jest.restoreAllMocks();
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const resolveConnection = async () => {
  mongoose.connection.readyState = 1;
  return mongoose;
};

describe("MongoDB connection lifecycle", () => {
  it("reuses an established connection", async () => {
    mongoose.connection.readyState = 1;

    await expect(connectMongo()).resolves.toBe(mongoose);
    expect(mongoose.connect).not.toHaveBeenCalled();
  });

  it("shares one pending connection across concurrent callers", async () => {
    let finishConnection;
    mongoose.connect.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishConnection = () => {
            mongoose.connection.readyState = 1;
            resolve(mongoose);
          };
        }),
    );

    const callers = [connectMongo(), connectMongo(), connectMongo()];
    expect(mongoose.connect).toHaveBeenCalledTimes(1);
    finishConnection();

    await expect(Promise.all(callers)).resolves.toEqual([
      mongoose,
      mongoose,
      mongoose,
    ]);
  });

  it("allows another attempt after the shared startup connection fails", async () => {
    mongoose.connect
      .mockRejectedValueOnce(new Error("Temporary network failure"))
      .mockImplementationOnce(resolveConnection);

    await expect(Promise.all([connectMongo(), connectMongo()])).rejects.toThrow(
      "Temporary network failure",
    );
    expect(mongoose.connect).toHaveBeenCalledTimes(1);

    await expect(connectMongo()).resolves.toBe(mongoose);
    expect(mongoose.connect).toHaveBeenCalledTimes(2);
  });

  it("reconnects after a previously established connection is disconnected", async () => {
    mongoose.connect.mockImplementation(resolveConnection);
    await connectMongo();
    mongoose.connection.readyState = 0;

    await expect(connectMongo()).resolves.toBe(mongoose);
    expect(mongoose.connect).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, "", "   "])(
    "rejects missing production configuration (%p) without using localhost",
    async (uri) => {
      process.env.NODE_ENV = "production";
      if (uri === undefined) delete process.env.MONGODB_URI;
      else process.env.MONGODB_URI = uri;

      await expect(connectMongo()).rejects.toThrow("MONGODB_URI is not set.");
      expect(mongoose.connect).not.toHaveBeenCalled();

      process.env.MONGODB_URI = "mongodb://localhost:27017/connection-test";
      mongoose.connect.mockImplementation(resolveConnection);
      await expect(connectMongo()).resolves.toBe(mongoose);
    },
  );

  it("keeps the localhost default for development", async () => {
    delete process.env.MONGODB_URI;
    mongoose.connect.mockImplementation(resolveConnection);

    await connectMongo();

    expect(mongoose.connect).toHaveBeenCalledWith(
      "mongodb://localhost:27017/ai-assistant",
      expect.any(Object),
    );
  });
});

describe("Database request guard", () => {
  const createApp = () => {
    const app = express();
    const handler = jest.fn((_req, res) => res.json({ database: "ready" }));
    app.get("/probe", requireMongoConnection, handler);
    return { app, handler };
  };

  it("waits for the connection before running the route handler", async () => {
    let finishConnection;
    let markStarted;
    const started = new Promise((resolve) => {
      markStarted = resolve;
    });
    mongoose.connect.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishConnection = () => {
            mongoose.connection.readyState = 1;
            resolve(mongoose);
          };
          markStarted();
        }),
    );
    const { app, handler } = createApp();
    const response = request(app)
      .get("/probe")
      .then((result) => result);

    await started;
    expect(handler).not.toHaveBeenCalled();
    finishConnection();

    expect((await response).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("returns a safe 503 during an outage and recovers on the next request", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    mongoose.connect
      .mockRejectedValueOnce(new Error("Private connection diagnostic"))
      .mockImplementationOnce(resolveConnection);
    const { app, handler } = createApp();

    const failed = await request(app).get("/probe");
    expect(failed.status).toBe(503);
    expect(failed.body).toEqual({
      message: "Database temporarily unavailable. Please try again.",
    });
    expect(handler).not.toHaveBeenCalled();

    const recovered = await request(app).get("/probe");
    expect(recovered.status).toBe(200);
    expect(recovered.body).toEqual({ database: "ready" });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(mongoose.connect).toHaveBeenCalledTimes(2);
  });

  it("keeps JWT validation available while database-backed auth routes return 503", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    process.env.JWT_SECRET = "test-only-jwt-secret";
    mongoose.connect.mockRejectedValue(new Error("Database unavailable"));
    const jwt = require("jsonwebtoken");
    const authRouter = require("../src/routes/auth").default;
    const user = require("../src/models/User").default;
    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRouter);

    const token = jwt.sign({ id: "test-user" }, process.env.JWT_SECRET);
    const validation = await request(app)
      .get("/api/auth/validate-token")
      .set("Authorization", `Bearer ${token}`);
    expect(validation.status).toBe(200);
    expect(validation.body).toEqual({ valid: true });
    expect(mongoose.connect).not.toHaveBeenCalled();

    const signup = await request(app).post("/api/auth/signup").send({
      email: "connection-test@example.com",
      password: "test-password",
    });
    expect(signup.status).toBe(503);
    expect(user.findOne).not.toHaveBeenCalled();
  });
});
