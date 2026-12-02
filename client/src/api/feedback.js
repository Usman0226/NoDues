import axiosInstance from './axiosInstance';

export const submitFeedback = (data) => axiosInstance.post('/feedback', data);

export const getFeedback = (params) => axiosInstance.get('/feedback', { params });

export const updateFeedback = (id, data) => axiosInstance.patch(`/feedback/${id}`, data);

export const deleteFeedback = (id) => axiosInstance.delete(`/feedback/${id}`);
