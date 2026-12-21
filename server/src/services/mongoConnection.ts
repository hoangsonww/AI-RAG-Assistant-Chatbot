import mongoose from "mongoose";

let connectionPromise: Promise<typeof mongoose> | null = null;

export const connectMongo = async (): Promise<typeof mongoose> => {
  if (mongoose.connection.readyState === 1) return mongoose;

  if (!connectionPromise) {
    const uri =
      process.env.MONGODB_URI?.trim() ||
      (process.env.NODE_ENV !== "production"
        ? "mongodb://localhost:27017/ai-assistant"
        : undefined);

    if (!uri) throw new Error("MONGODB_URI is not set.");

    // Share the in-flight attempt across concurrent requests. Clear it on both
    // outcomes so a failed connection or later disconnect can be retried.
    connectionPromise = mongoose
      .connect(uri, {
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 45000,
        heartbeatFrequencyMS: 10000,
        maxPoolSize: 10,
        minPoolSize: 2,
        retryWrites: true,
        retryReads: true,
      })
      .then(
        (connection) => {
          connectionPromise = null;
          return connection;
        },
        (error) => {
          connectionPromise = null;
          throw error;
        },
      );
  }

  return connectionPromise;
};
