import api from './axiosInstance';

export const getEmailStatus = () => api.get('/auth/diag/status');

export const getEmailLogs = (params = {}) => api.get('/auth/diag/logs', { params });

export const runConnectivityTest = (accountId = null) =>
  api.post('/auth/diag/test', accountId ? { accountId } : {});

export const sendTestEmail = (data) => api.post('/auth/diag/send-test', data);

export const getEmailOutbox = (params = {}) => api.get('/auth/diag/outbox', { params });

export const retryOutboxEmail = (id) => api.post(`/auth/diag/outbox/${id}/retry`);

export const retryAllOutboxEmails = () => api.post('/auth/diag/outbox/retry-all');
