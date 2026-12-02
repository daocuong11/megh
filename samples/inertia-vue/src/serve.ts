import app from './app';

async function serve() {
  const port = Number(process.env.PORT) || 4000;
  await app.run(port);
}

serve();
