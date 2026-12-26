const express = require('express');
const agentController = require('../controllers/agentController');
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(authenticateToken, authorizeRoles('admin'));
router.get('/status', agentController.getStatus);
router.post('/run', agentController.runNow);
router.patch('/settings', agentController.updateSettings);

module.exports = router;
