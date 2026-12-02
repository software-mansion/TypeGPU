/*! coi-serviceworker v0.1.7 - Guido Zuidhof and contributors, licensed under MIT */

// This service worker is responsible for intercepting fetch requests to
// assets hosted on the same origin, and attaching CORS headers that
// allow SharedArrayBuffer to function (required by @rolldown/browser).
//
// Modified: cross-origin isolation is only applied to pages that need it (see
// `COI_PATHS`, keep in sync with `astro.config.mjs`). Safari supports neither `COEP: credentialless` nor
// `<iframe credentialless>`, so isolating every page falls back to `require-corp`,
// which blocks third-party embeds like the YouTube videos on the landing page.

const COI_PATHS = [
  // SharedArrayBuffer for @rolldown/browser
  '/TypeGPU/translator',
  // High-resolution timers for more precise measurements
  '/TypeGPU/benchmark',
  // Multithreaded WASM in onnxruntime-web (e.g. "Background Segmentation")
  '/TypeGPU/examples',
];

function requiresCrossOriginIsolation(pathname) {
  return COI_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

let coepCredentialless = false;
if (typeof window === 'undefined') {
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

  self.addEventListener('message', (ev) => {
    if (!ev.data) {
      return;
    }

    if (ev.data.type === 'deregister') {
      self.registration
        .unregister()
        .then(() => {
          return self.clients.matchAll();
        })
        .then((clients) => {
          for (const client of clients) {
            client.navigate(client.url);
          }
        });
    } else if (ev.data.type === 'coepCredentialless') {
      coepCredentialless = ev.data.value;
    }
  });

  self.addEventListener('fetch', (event) => {
    const r = event.request;
    if (r.cache === 'only-if-cached' && r.mode !== 'same-origin') {
      return;
    }

    // Pages that don't need cross-origin isolation are served untouched.
    if (r.mode === 'navigate' && !requiresCrossOriginIsolation(new URL(r.url).pathname)) {
      return;
    }

    const request =
      coepCredentialless && r.mode === 'no-cors'
        ? new Request(r, {
            credentials: 'omit',
          })
        : r;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.status === 0) {
            return response;
          }

          const newHeaders = new Headers(response.headers);
          newHeaders.set(
            'Cross-Origin-Embedder-Policy',
            coepCredentialless ? 'credentialless' : 'require-corp',
          );
          if (!coepCredentialless) {
            newHeaders.set('Cross-Origin-Resource-Policy', 'cross-origin');
          }
          newHeaders.set('Cross-Origin-Opener-Policy', 'same-origin');

          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: newHeaders,
          });
        })
        .catch((e) => console.error(e)),
    );
  });
} else {
  (() => {
    if (!requiresCrossOriginIsolation(window.location.pathname)) {
      // This page was served by an outdated version of this service worker, which isolated every page.
      // Reload once the updated worker takes over, so that embeds work right away. Runs at most once per session.
      if (
        window.crossOriginIsolated &&
        navigator.serviceWorker?.controller &&
        !window.sessionStorage.getItem('coiOutdatedReload')
      ) {
        window.sessionStorage.setItem('coiOutdatedReload', 'true');
        navigator.serviceWorker.addEventListener(
          'controllerchange',
          () => window.location.reload(),
          {
            once: true,
          },
        );
        void navigator.serviceWorker
          .getRegistration()
          .then((registration) => registration?.update());
      }
      return;
    }

    const reloadedBySelf = window.sessionStorage.getItem('coiReloadedBySelf');
    window.sessionStorage.removeItem('coiReloadedBySelf');
    const coepDegrading = reloadedBySelf === 'coepdegrade';

    // You can customize the behavior of this script through a global `coi` variable.
    const coi = {
      shouldRegister: () => !reloadedBySelf,
      shouldDeregister: () => false,
      coepCredentialless: () => true,
      coepDegrade: () => true,
      doReload: () => window.location.reload(),
      quiet: false,
      ...window.coi,
    };

    const n = navigator;
    const controlling = !!n.serviceWorker && !!n.serviceWorker.controller;

    // Record the failure if the page is served by serviceWorker.
    if (controlling && !window.crossOriginIsolated) {
      window.sessionStorage.setItem('coiCoepHasFailed', 'true');
    }
    const coepHasFailed = window.sessionStorage.getItem('coiCoepHasFailed');

    if (controlling) {
      // Reload only on the first failure.
      const reloadToDegrade = coi.coepDegrade() && !(coepDegrading || window.crossOriginIsolated);
      n.serviceWorker.controller.postMessage({
        type: 'coepCredentialless',
        value:
          reloadToDegrade || (coepHasFailed && coi.coepDegrade())
            ? false
            : coi.coepCredentialless(),
        // oxlint-disable-next-line unicorn/require-post-message-target-origin
      });
      if (reloadToDegrade) {
        if (!coi.quiet) {
          console.log('Reloading page to degrade COEP.');
        }
        window.sessionStorage.setItem('coiReloadedBySelf', 'coepdegrade');
        coi.doReload('coepdegrade');
      }

      if (coi.shouldDeregister()) {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin
        n.serviceWorker.controller.postMessage({ type: 'deregister' });
      }
    }

    // If we're already coi: do nothing. Perhaps it's due to this script doing its job, or COOP/COEP are
    // already set from the origin server. Also if the browser has no notion of crossOriginIsolated, just give up here.
    if (window.crossOriginIsolated || !coi.shouldRegister()) return;

    if (!window.isSecureContext) {
      if (!coi.quiet) {
        console.log('COOP/COEP Service Worker not registered, a secure context is required.');
      }
      return;
    }

    // In some environments (e.g. Firefox private mode) this won't be available
    if (!n.serviceWorker) {
      if (!coi.quiet) {
        console.error('COOP/COEP Service Worker not registered, perhaps due to private mode.');
      }
      return;
    }

    n.serviceWorker.register(window.document.currentScript.src).then(
      (registration) => {
        if (!coi.quiet) {
          console.log('COOP/COEP Service Worker registered', registration.scope);
        }

        registration.addEventListener('updatefound', () => {
          if (!coi.quiet) {
            console.log('Reloading page to make use of updated COOP/COEP Service Worker.');
          }
          window.sessionStorage.setItem('coiReloadedBySelf', 'updatefound');
          coi.doReload();
        });

        // If the registration is active, but it's not controlling the page
        if (registration.active && !n.serviceWorker.controller) {
          if (!coi.quiet) {
            console.log('Reloading page to make use of COOP/COEP Service Worker.');
          }
          window.sessionStorage.setItem('coiReloadedBySelf', 'notcontrolling');
          coi.doReload();
        }
      },
      (err) => {
        if (!coi.quiet) {
          console.error('COOP/COEP Service Worker failed to register:', err);
        }
      },
    );
  })();
}
