---
"@adonis-agora/cms": minor
"@adonis-agora/cms-admin": minor
"@adonis-agora/cms-react": patch
---

`cms:eject-admin`: people can now bring their own front-end for the panel.

The command copies the admin and cms-react sources into `resources/js/admin/` in the app (entry, Vite config using the new `cmsAdmin()` plugin from `@adonis-agora/cms-admin/vite`, index.html and a README with the build dependencies), skipping existing files unless `--force`. The admin provider detects the ejected project: it serves the project's `dist/` build in production and mounts its Vite dev server in middleware mode under `admin.path` in development (Fast Refresh), falling back to the embedded bundle whenever the ejected project or its build is absent. The panel's mount wiring moved to `mountCmsAdmin()` so an ejected entry is a one-liner.

Both source trees now ship in their packages (`src/` in `files`) so the command can copy them from an installed package. Docs gain a "Bring your own front" section covering ejection and building a bespoke UI on the schema endpoint, the REST `AdminClient`, or the Local API.
