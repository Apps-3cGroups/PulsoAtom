const path = require('node:path').posix;

const DEPLOY_ROOT = '/var/www/nodeapps';
const PROJECT_FOLDER = 'PulsoAtom';

const atomDelivery = { ATOM_S3_DAILY_FROM: '2026-12-29' };

module.exports = {
  apps: [
    {
      name: 'pulso-atom-api',
      cwd: path.join(DEPLOY_ROOT, PROJECT_FOLDER, 'api'),
      script: 'server.js',
      env: { PORT: 4001, ...atomDelivery },
    },
    {
      name: 'pulso-atom-s3',
      cwd: path.join(DEPLOY_ROOT, PROJECT_FOLDER, 'api'),
      script: 'scripts/atom-s3-daily.js',
      instances: 1,
      restart_delay: 5000,
      env: { ...atomDelivery },
    },
    {
      name: 'pulso-atom-web',
      cwd: path.join(DEPLOY_ROOT, PROJECT_FOLDER, 'web'),
      script: 'server.js',
      env: { PORT: 3000 },
    },
  ],
};
