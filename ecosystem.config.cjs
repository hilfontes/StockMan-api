// PM2 — API StockMan em produção. Uma única instância (fork): as tarefas agendadas
// (resumos por email, selagem da auditoria, agendamentos de relatórios) não podem correr em duplicado.
module.exports = {
  apps: [
    {
      name: 'stockman-api',
      cwd: __dirname,
      script: 'dist/main.js',
      exec_mode: 'fork',
      instances: 1,
      env: { NODE_ENV: 'production' },
      max_memory_restart: '700M',
      kill_timeout: 10000,
      time: true,
    },
  ],
};
