import { Megh, type MeghSession } from '@meghjs/core';
import { ContactsController } from './controllers/contacts.controller';

const app = Megh.createApplication();

// Sessions carry validation errors and flash messages to the next page.
app.useSession({
  secret: process.env.SESSION_SECRET ?? 'dev-only-session-secret-change-me-0123456789',
});
// views/app.megh.html is the HTML document for first visits.
app.useViews();
// The frontend/ build (public/build) at /build/, and @vite in views.
app.useVite();
// The asset version comes from the Vite build: open tabs reload after a new one.
app.useInertia();
app.shareInertia('appName', 'Megh Contacts');
// A function, so it runs per request: each visitor sees only their own flash.
app.shareInertia('flash', ({ session }: { session?: MeghSession }) => ({
  success: session?.get<string>('success') ?? null,
}));

app.useControllers([ContactsController]);

export default app;
