import { Request, Response, NextFunction } from "express";
import { connectMongo } from "../services/mongoConnection";

export const requireMongoConnection = async (
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    await connectMongo();
  } catch (error) {
    console.error("MongoDB connection unavailable:", error);
    res.status(503).json({
      message: "Database temporarily unavailable. Please try again.",
    });
    return;
  }

  next();
};
