import { Router } from 'express';
import {
  login,
  studentLogin,
  changePassword,
  logout,
  getMe,
  getEmailStats,
  getEmailLogs,
  runEmailDiag,
  sendEmailTest,
  getEmailOutbox,
  retryEmailOutboxItem,
  retryAllEmailOutbox,
  forgotPassword,
} from '../Controllers/authController.js';
import { protect } from '../middlewares/auth.js';
import { RoleGuard } from '../middlewares/RoleGuard.js';

import { authLimiter } from '../middlewares/rateLimiter.js';

const router = Router();

router.post('/login', authLimiter, login);

router.post('/student-login', authLimiter, studentLogin);
router.post('/forgot-password', authLimiter, forgotPassword);

router.post(
  '/change-password',
  authLimiter,
  protect,
  RoleGuard(['admin', 'faculty', 'hod', 'ao']),
  changePassword
);

router.post('/logout', protect, logout);

router.get('/me', protect, getMe);
router.get('/diag/status', protect, RoleGuard(['admin']), getEmailStats);
router.get('/diag/logs', protect, RoleGuard(['admin']), getEmailLogs);
router.post('/diag/test', protect, RoleGuard(['admin']), runEmailDiag);
router.post('/diag/send-test', protect, RoleGuard(['admin']), sendEmailTest);
router.get('/diag/outbox', protect, RoleGuard(['admin']), getEmailOutbox);
router.post('/diag/outbox/retry-all', protect, RoleGuard(['admin']), retryAllEmailOutbox);
router.post('/diag/outbox/:id/retry', protect, RoleGuard(['admin']), retryEmailOutboxItem);

export default router;
