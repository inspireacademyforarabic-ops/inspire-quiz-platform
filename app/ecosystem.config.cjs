module.exports = {
  apps: [
    {
      name: 'webapp',
      script: 'npx',
      // Serve the built OpenNext worker (run `npx opennextjs-cloudflare build` first).
      args: 'wrangler dev --ip 0.0.0.0 --port 3000',
      env: { NODE_ENV: 'development', PORT: 3000 },
      watch: false,
      instances: 1,
      exec_mode: 'fork'
    }
  ]
}
