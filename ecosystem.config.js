module.exports = {
  apps: [
    {
      name: 'ayaya',
      script: 'npm',
      args: 'start',
      cwd: '/root/patrickmarshall/ayayaya-bot',
      // NOT node_args: pm2 passes those to the `npm` wrapper, and the
      // `node app.js` child never sees them. NODE_OPTIONS is inherited,
      // and without it Telegram is reached over IPv6, which times out here.
      env: {
        NODE_OPTIONS: '--dns-result-order=ipv4first',
      },
      restart_delay: 5000, // wait 5s before restart so port 3000 is freed
      max_restarts: 20,
      min_uptime: '10s',
    },
  ],
};
