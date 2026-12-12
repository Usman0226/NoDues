import 'dotenv/config';
import mongoose from 'mongoose';
import app from './src/app.js';
import connectDB from './src/config/db.js';
import logger from './src/utils/logger.js';
import { initChangeStreams } from './src/utils/changeStream.js';
import { startSyncWorker, stopSyncWorker } from './src/services/syncOutbox.js';
import { startEmailWorker, stopEmailWorker } from './src/services/emailOutbox.js';

process.on('uncaughtException', (err) => {
  logger.error('UNCAUGHT EXCEPTION! Shutting down...', {
    name: err.name,
    message: err.message,
    stack: err.stack,
  });
  process.exit(1);
});

const requiredEnv = ['MONGODB_URI', 'JWT_SECRET', 'NODE_ENV'];
const missingEnv = requiredEnv.filter(key => !process.env[key]);

if (missingEnv.length > 0) {
  logger.error('CRITICAL: Missing environment variables', { missing: missingEnv });
  process.exit(1);
}

const start = async () => {
  await connectDB();
  
  initChangeStreams();
  startSyncWorker();
  startEmailWorker();

  const PORT   = process.env.PORT || 5000;
  const server = app.listen(PORT, () => {
    logger.info(
      `Server running in ${process.env.NODE_ENV || 'development'} mode on port ${PORT}`
    );
  });

  // Match/exceed Nginx upstream keepalive (60s) to prevent 502 race conditions under spike load
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  process.on('unhandledRejection', (err) => {
    logger.error('UNHANDLED REJECTION! Shutting down...', {
      name: err.name,
      message: err.message,
      stack: err.stack,
    });
    server.close(() => process.exit(1));
  });

  const gracefulShutdown = (signal) => {
    logger.info(`${signal} received. Shutting down gracefully...`);
    stopSyncWorker();
    stopEmailWorker();
    server.close(async () => {
      await mongoose.connection.close();
      logger.info('Processes closed.');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT',  () => gracefulShutdown('SIGINT'));
};

start();
