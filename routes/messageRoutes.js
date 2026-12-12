import express from 'express';
import { protectRoute } from '../middleware/auth.js';
import { getMessages, getUserForSidebar, markMessageAsSeen, sendMessage, editMessage, unsendMessage, reactToMessage } from '../controllers/messageController.js';
import { updateDisappearingMode, leaveConversation } from '../controllers/conversationController.js';

const router = express.Router();
router.use(protectRoute);
router.get('/users', getUserForSidebar);
router.put('/conversations/:peerId/disappearing', updateDisappearingMode);
router.post('/conversations/:peerId/leave', leaveConversation);
router.get('/:id', getMessages);
router.put('/mark/:id', markMessageAsSeen);
router.post('/send/:id', sendMessage);
router.patch('/:id', editMessage);
router.delete('/:id', unsendMessage);
router.put('/:id/reaction', reactToMessage);
export default router;
