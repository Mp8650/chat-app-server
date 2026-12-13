import express from 'express';
import { protectRoute } from '../middleware/auth.js';
import { searchPeople, requestConnection, acceptConnection, dismissRequest, removeConnection } from '../controllers/connectionController.js';

const router = express.Router();
router.use(protectRoute);
router.get('/search', searchPeople);
router.post('/:peerId/request', requestConnection);
router.post('/:peerId/accept', acceptConnection);
router.delete('/:peerId/request', dismissRequest);
router.delete('/:peerId', removeConnection);
export default router;
