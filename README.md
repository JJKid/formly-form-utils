# formly-form-utils

English | [Español](README.es.md)

Angular library providing shared operations to obtain publications, request temporary permissions, save responses locally and coordinate submission to the backend. A host application combines these operations with a Formly viewer; the backend verifies authorization and acknowledges individual responses.

## Compatibility

| Package | Compatible version |
| --- | --- |
| formly-form-utils | 2.0.0 |
| Angular | ^20.3.31 / ^22.3.2 |
| @ngx-formly/core | ^7.1.0 / ^11.2.0 |
| RxJS | ~7.8.0 |
| Project TypeScript | 5.9.3 |
| zone.js | ~0.15.1 |
| PouchDB | ^9.0.0 |

This table describes source prepared for version 2.0.0, not yet published to npm. Local integrations install the `.tgz` generated with `npm pack ./dist/formly-form-utils` instead of importing library source files.

## Responsibilities

- Read a protected public catalog.
- Open published forms through a shared link containing `entryCode`.
- Cache catalogs or form definitions where applicable.
- Save responses in local PouchDB.
- Synchronize responses with the backend.
- Expose observable catalog and synchronization state.

## Host application configuration

Configure only the workflows your application offers:

- **Shared links only:** omit `catalogBootstrapToken`; the link's `entryCode` requests permission for that form. Catalog access is not requested.
- **Catalog and shared links:** configure `catalogBootstrapToken`, as below. The library exchanges it only when requesting the catalog; shared links retain their own permissions.

The application supplies the base URL and its identifier; the library reads routes from the runtime manifest. Do not copy every endpoint into application configuration. The server determines permission expirations; the library uses those values and cannot extend them through a local setting. Storage selection and route overrides are advanced configuration.

```ts
FormlyUtilsModule.forRoot({
  pouchDB: {
    localAnswersStoreName: 'buzon-puma-answers',
    localFormsCatalogStoreName: 'buzon-puma-forms-catalog',
  },
  bff: {
    apiBaseUrl: 'http://localhost:3000',
    consumerAppId: 'buzonPuma',
    catalogBootstrapToken: 'catalog_bootstrap_xxx',
    publicCatalogTokenStorage: 'local',
    publicFormAccessSessionStorage: 'session',
  },
  auth: {
    authStrategy: 'none',
    requestCredentialsPolicy: 'omit',
  },
})
```

## Public workflow

1. The host reads the public runtime route manifest.
2. On first catalog use, it exchanges `catalogBootstrapToken` for a short-lived `catalogAccessToken` and a rotating `catalogRefreshToken`.
3. It requests the catalog with `Authorization: Bearer catalogAccessToken`.
4. It opens a catalog item or exchanges a shared link's `entryCode`.
5. It receives a `PublicFormAccessSession` containing separate read and submission permissions, their expirations and the access source (`catalog` or `shared-link`).
6. It requests the Formly definition with `Authorization: Bearer <accessSession.formReadToken>`.
7. It saves responses locally and sends them with `responseSubmissionToken`; only an individual acknowledgment permits marking a response delivered.

On reload, `resumeFormAccess()` reuses the stored, unexpired permission for that form. Shared-link access is not converted into catalog access. An offline download stores the definition with its fields; caching catalog metadata alone cannot make the form executable. Opening it offline also requires an unexpired local read permission.

For a capture screen, load and keep the definition together with the permission used to read it:

```ts
const { definition, accessSession } =
  await catalog.loadFormDefinitionWithAccess(formId, entryCode);
// Render definition.formlyFields. Save/send this capture with
// accessSession.responseSubmissionToken and definition.publicationVersionId.
```

Keep this pair for the screen's lifetime; do not reread the replaceable session cache when sending. Another opening can replace that cache with a newer publication. The loader rejects a version mismatch, including offline copies, and caches only the definition, never its permissions. A queued capture can renew an unused catalog permission only for its original publication version; conflicts preserve its values and `localId`.

The first renewal sends `{ "catalogBootstrapToken": "<configured-token>" }`; later renewals send `{ "catalogRefreshToken": "<stored-token>" }`. The library stores the replacement rotating token; it does not overwrite the configured bootstrap value. The backend rejects both fields together or a credential under the wrong name. These credentials grant approved public catalog access, not editing or database access; browser configuration is not a secret store.

## Local capture isolation and retention

Answer queues, catalog caches and credentials are partitioned by normalized API URL and consumer application. Changing that context requires recreating an already-open answer/catalog service (normally by reloading the app). Old unscoped databases remain untouched; their captures are not automatically migrated or sent to a newly configured destination. Recovery of such legacy data requires an explicit, verified destination decision.

One durable capture is retained per form and submission permission. `getPublicCapture(formId, responseSubmissionToken)` restores its receipt after reload; repeated saves cannot replace the earlier payload or allocate another `localId`. Retry synchronization for that capture. A new response requires a new access session. Confirmed bodies are retained for at least seven days after `syncedAt`; subsequent queue maintenance removes only those bodies and keeps their receipts. It compacts previous revisions before marking cleanup complete; a failed compaction is retried. Pending, uncertain, malformed-date or unacknowledged captures are never removed by this cleanup. The sync status reports when confirmed bodies were removed.

## Expected endpoints

- `GET /formly-form/public/runtime-manifest`
- `POST /formly-form/public/apps/:consumerAppId/catalog-token/renew`
- `GET /formly-form/public/catalog`
- `POST /formly-form/public/catalog/forms/:id/open`
- `POST /formly-form/public/access/exchange`
- `GET /formly-form/public/forms/:id`
- `POST /formly-form/public/answers`

## Minimal Angular host

To verify an integration before npm publication, create a clean Angular application, install this library and `formly-form-viewer-material` from the prepared release archives, configure `FormlyUtilsModule.forRoot(...)` and open a published form. This checks that the host does not depend on the Form Builder editor or internal project paths.

## npm publication

**Publication is paused.** The following commands are for the future approved release, not a required setup step. Publish from `dist/formly-form-utils`, not the repository root. The root is a development project; `npm run build` generates the consumable package.

```bash
npm run build
cd dist/formly-form-utils
npm publish --access public
```

## Separation of responsibilities

This library needs neither CouchDB credentials nor its direct URL: it submits responses to the backend, which stores them. It does not need MongoDB credentials either; it obtains catalogs and form definitions through the API. Requesting or retaining a permission does not replace verification: the backend decides whether to allow reading a form or accepting a capture.
