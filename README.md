# formly-form-utils

## Upgrade to 2.0.0-rc.1

Update consuming applications to Angular 22.3.2 or later within Angular 22,
`@ngx-formly/core` 11.3.0 or later within Formly 11, and RxJS 7.8.2 or later
within RxJS 7.8. The package uses the Node.js versions supported by Angular 22.

Keep the existing PouchDB database names and CouchDB URL in `DB_CONFIG` to
continue using the same stored answers and catalog. The package includes its
browser build of PouchDB 9 with a patched `uuid` dependency. If the application
installed `pouchdb` solely for this library, remove that direct dependency.

From a source checkout, run `npm ci`, `npm run build`, and `npm run test:ci`.
The npm scripts generate the browser storage module before building or testing.
The browser tests use Chromium from Playwright or the executable set in
`CHROME_BIN`.
