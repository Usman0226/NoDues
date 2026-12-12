import api from './axiosInstance';

export const getSystemHealth = () => api.get('/health');
