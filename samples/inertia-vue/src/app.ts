import path from 'path';
import { Megh, type MeghSession } from '@meghjs/core';
import { loadAssets } from './assets';
import { ContactsController } from './controllers/contacts.controller';

const app = Megh.createApplication();
const assets = loadAssets();

app.useSession({
  secret: process.env.SESSION_SECRET ?? 'dev-only-session-secret-change-me-0123456789',
});
app.useStaticFiles({
  root: path.join(process.cwd(), 'public', 'build'),
  prefix: '/build/',
});
app.useViews({ root: path.join(process.cwd(), 'views') });
app.getViews().share('assets', assets);

app.useInertia({ rootView: 'app', version: assets?.version ?? '' });
app.shareInertia('appName', 'Megh Contacts');
// A function, so it runs per request: each visitor sees only their own flash.
app.shareInertia('flash', ({ session }: { session?: MeghSession }) => ({
  success: session?.get<string>('success') ?? null,
}));

app.useControllers([ContactsController]);

export default app;
