import { AdminClient, CmsProvider } from '@adonis-agora/cms-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../agora-kit/fonts';
import './index.css';
import { App } from './App.js';
import { csrfHeaders } from './csrf.js';

/**
 * Mounts the panel into `el` (default `#root`). The embedded bundle calls this from
 * `main.tsx`; an ejected project (`node ace cms:eject-admin`) calls it from its own
 * entry, so the front can be reshaped without forking the mount wiring.
 */
export function mountCmsAdmin(el: HTMLElement | null = document.getElementById('root')) {
  if (!el) return;

  const queryClient = new QueryClient({
    defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
  });

  // The build can pin the panel's language; otherwise it follows the editor's browser.
  const configuredLocale = import.meta.env.VITE_CMS_LOCALE ?? navigator.language;
  const adminLocale = configuredLocale.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en';
  document.documentElement.lang = adminLocale;

  // Shield's default CSRF config rejects writes that carry only cookies; echoing its own cookie
  // back is what makes saves land in an app with `@adonisjs/shield` installed.
  const client = new AdminClient({ headers: () => csrfHeaders() });

  // Drops on `upload` fields go through `POST /api/cms/uploads`; the app must configure
  // `cms.uploads.handler` for the endpoint to exist.
  const upload = (file: File, options: { field?: string; collection?: string }) =>
    client.upload(file, options);

  createRoot(el).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <CmsProvider client={client} locale={adminLocale} upload={upload}>
          <App />
        </CmsProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
