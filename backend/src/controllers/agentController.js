const {
  executeAgentRun,
  getAgentDashboardStatus,
  setScheduleEnabled,
} = require('../services/agentService');

const getStatus = async (req, res) => {
  try {
    const status = await getAgentDashboardStatus();
    return res.status(200).json({ success: true, ...status });
  } catch (error) {
    console.error('Error mengambil status AI Agent:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Gagal mengambil status AI Agent.',
    });
  }
};

const runNow = async (req, res) => {
  try {
    const run = await executeAgentRun('MANUAL');
    const status = await getAgentDashboardStatus();
    return res.status(200).json({
      success: true,
      message: `Agent selesai: ${run.found_count} ditemukan, ${run.inserted_count} ditambahkan, ${run.updated_count} diperbarui, ${run.rejected_count} ditolak, ${run.expired_count} kedaluwarsa.`,
      run,
      status,
    });
  } catch (error) {
    console.error('Error menjalankan AI Agent:', error);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Gagal menjalankan AI Agent.',
    });
  }
};

const updateSettings = async (req, res) => {
  const { schedule_enabled } = req.body || {};
  if (typeof schedule_enabled !== 'boolean') {
    return res.status(400).json({
      success: false,
      message: 'Nilai schedule_enabled harus berupa boolean.',
    });
  }

  try {
    const settings = await setScheduleEnabled(schedule_enabled);
    const status = await getAgentDashboardStatus();
    return res.status(200).json({
      success: true,
      message: schedule_enabled
        ? 'Jadwal otomatis AI Agent (08:00 WIB) diaktifkan.'
        : 'Jadwal otomatis AI Agent dinonaktifkan.',
      settings,
      status,
    });
  } catch (error) {
    console.error('Error memperbarui pengaturan AI Agent:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Gagal memperbarui pengaturan AI Agent.',
    });
  }
};

module.exports = {
  getStatus,
  runNow,
  updateSettings,
};
