const express = require('express');
const jobController = require('../controllers/jobController');
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');

const router = express.Router();

router.get('/guest', jobController.getGuestPublishedJobs);
router.get('/:jobId/apply-link', authenticateToken, authorizeRoles('student', 'admin'), jobController.getPublishedJobApplyLink);
router.get('/', authenticateToken, authorizeRoles('student', 'admin'), jobController.getPublishedJobs);

module.exports = router;
