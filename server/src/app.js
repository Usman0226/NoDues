import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { errorHandler } from './middlewares/errorHandler.js';
import { responseTimeLogger } from './middlewares/responseTime.js';
import logger from './utils/logger.js';

// Route imports 
import authRoutes          from './Routes/auth.routes.js';
import departmentRoutes    from './Routes/department.routes.js';
import subjectRoutes       from './Routes/subject.routes.js';
import classRoutes         from './Routes/class.routes.js';
import facultyRoutes       from './Routes/faculty.routes.js';
import studentRoutes       from './Routes/student.routes.js';
import batchRoutes         from './Routes/batch.routes.js';
import approvalRoutes      from './Routes/approval.routes.js';
import hodRoutes           from './Routes/hod.routes.js';
import studentPortalRoutes from './Routes/studentPortal.routes.js';
import sseRoutes           from './Routes/sse.routes.js';
import importRoutes        from './Routes/import.routes.js';
import taskRoutes          from './Routes/task.routes.js';
import coCurricularRoutes from './Routes/coCurricular.routes.js';
import notificationRoutes from './Routes/notification.routes.js';
import feedbackRoutes     from './Routes/feedback.routes.js';
import timetableRoutes    from './Routes/timetable.routes.js';
import wizardRoutes       from './Routes/wizard.routes.js';

import { apiLimiter, healthLimiter } from './middlewares/rateLimiter.js';

const app = express();

app.set('trust proxy', 1);

app.use(responseTimeLogger);

app.use(helmet());

const allowedOrigins = [
  process.env.CLIENT_URL,
  'http://localhost:5173',  
  'https://nodues-arcclub.tech',
  'https://www.nodues-arcclub.tech',    
  /\.vercel\.app$/,        
  /\.trycloudflare\.com$/  
];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      
      const isAllowed = allowedOrigins.some(pattern => {
        if (pattern instanceof RegExp) return pattern.test(origin);
        return pattern === origin;
      });

      if (isAllowed) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
  })
);

app.use(compression({ 
  level: 6, 
  threshold: 1024,
  filter: (req, res) => {
    if (req.originalUrl?.includes('/sse') || req.headers.accept === 'text/event-stream') {
      return false;
    }
    return compression.filter(req, res);
  }
}));

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(cookieParser());

if (process.env.NODE_ENV !== 'production') {
  app.use(morgan('dev'));
}

const healthCheckHandler = (_req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  const statusCode = dbReady ? 200 : 503;
  const provider = process.env.SERVER_PROVIDER || (process.env.RENDER ? 'render' : 'local');

  res.status(statusCode).json({
    success: dbReady,
    status: dbReady ? 'ok' : 'down',
    timestamp: new Date().toISOString(),
    checks: {
      db: dbReady ? 'ok' : 'error',
    },
    data: {
      status: dbReady ? 'healthy' : 'unhealthy',
      provider,
      timestamp: Date.now(),
      env: process.env.NODE_ENV || 'development',
      uptimeSec: Math.floor(process.uptime()),
    },
  });
};

app.get('/health', healthLimiter, healthCheckHandler);
app.get('/api/health', healthLimiter, healthCheckHandler);


app.use('/api', apiLimiter);

app.use('/api/auth',        authRoutes);
app.use('/api/departments', departmentRoutes);
app.use('/api/subjects',    subjectRoutes);
app.use('/api/classes',     classRoutes);
app.use('/api/faculty',     facultyRoutes);
app.use('/api/students',    studentRoutes);
app.use('/api/batch',       batchRoutes);
app.use('/api/approvals',   approvalRoutes);
app.use('/api/hod',         hodRoutes);
app.use('/api/student',     studentPortalRoutes);
app.use('/api/sse',         sseRoutes);
app.use('/api/import',      importRoutes);
app.use('/api/tasks',       taskRoutes);
app.use('/api/co-curricular', coCurricularRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/feedback',      feedbackRoutes);
app.use('/api/timetable',     timetableRoutes);
app.use('/api/wizard',        wizardRoutes);

app.use((_req, res) => {
  res.status(404).json({
    success: false,
    error: {
      code:       'NOT_FOUND',
      message:    'The requested resource does not exist',
      statusCode: 404,
    },
  });
});

app.use(errorHandler);

export default app;