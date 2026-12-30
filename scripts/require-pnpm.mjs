const agent = process.env.npm_config_user_agent ?? '';
if (!agent.startsWith('pnpm/')) {
  console.error('This repository requires pnpm. Run: corepack enable && pnpm install');
  process.exit(1);
}
