import express from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import cors from "cors";
import morgan from "morgan";

import { ENV } from "./config/env";
import { logger } from "./config/logger";

import { requestMiddleware } from "./middlewares/request.middleware";
import { errorHandler } from "./middlewares/error.middleware";
import { validateApiKey } from "./middlewares/apiKey.middleware";
import { globalRateLimiter } from "./middlewares/rateLimit.middleware";
import { auditLogMiddleware } from "./middlewares/auditLog.middleware";

import testRoutes from "./routes/test.routes";
import efRoutes from "./routes/modules/ef_factor/ef.routes";
import testEfRoutes from "./routes/modules/ef_factor/test.ef.routes";
import processMasterRoutes from "./routes/modules/process_master/process_master.routes";

import { swaggerServe, swaggerSetup } from "./config/swagger";
import tempRoutes from "./routes/scenario_analysis/temp_routes";
import { apiUsageLogMiddleware } from "./middlewares/apiUsageLog.middleware";
import sourceSelectionRoutes from "./routes/modules/ef_factor/source_selection.routes";

const app = express();

// SECURITY HEADERS
app.use(helmet());

// REQUEST PARSER
app.use(express.json({ limit: "20kb" }));
app.use(cookieParser());

// REQUEST CONTEXT / CORRELATION ID
app.use(requestMiddleware);

// CORS CONFIGURATION
const normalizeOrigin = (value: string) =>
  value.trim().toLowerCase().replace(/\/+$/, "");

const allowedOrigins = (ENV.ALLOWED_ORIGINS || "")
  .split(",")
  .map(normalizeOrigin)
  .filter(Boolean);
const allowAllOrigins = allowedOrigins.includes("*");

app.use(
  cors({
    origin: function (origin, callback) {
      // Allow mobile apps / Postman / server-to-server
      if (!origin) {
        return callback(null, true);
      }

      if (allowAllOrigins || allowedOrigins.includes(normalizeOrigin(origin))) {
        return callback(null, true);
      }

      logger.warn({
        message: "Blocked by CORS",
        origin,
      });

      return callback(new Error("Not allowed by CORS"));
    },

    credentials: true,

    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],

    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "x-api-key",  //later should  be removed
      "x-correlation-id",
    ],

    optionsSuccessStatus: 200,
  }),
);

// Apply a baseline request limit before authentication and route handling.
app.use(globalRateLimiter);

// REQUEST LOGGING
morgan.token("correlation-id", (req: any) => req.correlationId);

app.use(
  morgan(
    ":method :url :status :response-time ms - :res[content-length] [cid::correlation-id]",
    {
      stream: {
        write: (message) => {
          logger.info(message.trim());
        },
      },
    },
  ),
);

// GLOBAL API KEY MIDDLEWARE

app.use((req, res, next) => {
  // Public routes
  if (
    req.method === "OPTIONS" ||
    req.path === "/" ||
    req.path === "/health" ||
    req.path.startsWith("/swagger")
  ) {
    return next();
  }

  const apiKey = req.headers["x-api-key"];

  if (apiKey !== ENV.API_KEY) {
    logger.warn({
      message: "API key mismatch",
      path: req.originalUrl,
      method: req.method,
      ip: req.ip,
      correlationId: req.correlationId,
    });

    return res.status(403).json({
      success: false,
      message: "Forbidden",
      correlationId: req.correlationId,
    });
  }

  next();
});

app.use(auditLogMiddleware);
app.use(apiUsageLogMiddleware);

// SWAGGER
app.use("/swagger", swaggerServe, swaggerSetup);

// Base Route
app.get("/", (_req, res) => {
  res.send("Server is running!");
});

// Health Route
app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "healthy",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// API ROUTES

// Test Routes
app.use("/api/v1/test", testRoutes);
app.use("/api/v1/test/ef", testEfRoutes);

// Emission Factor Routes
app.use("/api/v1/ef", efRoutes);

// Process Master Routes
app.use("/api/v1/process-master", processMasterRoutes);

// EF Multisource selection routes
app.use("/api/v1/implementation", sourceSelectionRoutes);

//Temp Routes
app.use("/api/v1/temp", tempRoutes);

// GLOBAL ERROR HANDLER
app.use(errorHandler);

export default app;
