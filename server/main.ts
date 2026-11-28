import { createShawarmolyServer } from './index.js';

if (import.meta.main) {
  const port = Number(process.env.PORT) || 3001;
  createShawarmolyServer({ port })
    .then((handle) => {
      console.log(`SHAWARMOLY server listening on http://localhost:${handle.port}`);
      const shutdown = async () => {
        await handle.close();
        process.exit(0);
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start SHAWARMOLY server:', err);
      process.exit(1);
    });
}
