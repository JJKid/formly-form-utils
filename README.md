# formly-form-utils

Libreria Angular para leer catalogo publico, guardar respuestas localmente y sincronizarlas con el backend.

## Compatibilidad

| Paquete | Version compatible |
| --- | --- |
| formly-form-utils | 1.0.3 |
| Angular | ^19.2.25 |
| @ngx-formly/core | ^7.0.1 |
| RxJS | ~7.8.0 |
| TypeScript | ~5.6.x |
| zone.js | ~0.15.0 |
| PouchDB | ^9.0.0 |

Nota de auditoria: `npm run build`, `npm test -- --watch=false --browsers=ChromeHeadless` y `npm pack --dry-run ./dist/formly-form-utils` pasan, pero `npm audit` no queda limpio en Angular 19/PouchDB. Una version security-clean requeriria una migracion mayor.

## Responsabilidad

- leer catalogo publico protegido
- abrir formularios publicados por link compartible con `entryCode`
- cachear catalogo o formularios si aplica
- guardar respuestas en PouchDB local
- sincronizar respuestas con el backend
- exponer estado observable de catalogo y sincronizacion

## Contrato que inyecta la app host

```ts
FormlyUtilsModule.forRoot({
  pouchDB: {
    localAnswersStoreName: 'buzon-puma-answers',
    localFormsCatalogStoreName: 'buzon-puma-forms-catalog',
  },
  bff: {
    apiBaseUrl: 'http://localhost:3000',
    consumerAppId: 'buzonPuma',
    initialCatalogRefreshToken: 'catalog_refresh_xxx',
    publicCatalogTokenStorage: 'local',
    publicFormAccessSessionStorage: 'session',
  },
  auth: {
    authStrategy: 'none',
    requestCredentialsPolicy: 'omit',
  },
})
```

## Flujo publico actual

1. la app host consulta el manifiesto publico de rutas
2. si usa catalogo, renueva `initialCatalogRefreshToken` por un `catalogAccessToken` corto
3. pide el catalogo con `Authorization: Bearer catalogAccessToken`
4. abre un formulario desde catalogo o intercambia un `entryCode` de link compartible
5. recibe una `PublicFormAccessSession` con token temporal del formulario
6. pide la definicion Formly con `Authorization: Bearer <accessSession.formAccessToken>`
7. guarda respuestas localmente y sincroniza via backend

## Endpoints esperados

- `GET /formly-form/public/runtime-manifest`
- `POST /formly-form/public/apps/:consumerAppId/catalog-token/renew`
- `GET /formly-form/public/catalog`
- `POST /formly-form/public/catalog/forms/:id/open`
- `POST /formly-form/public/access/exchange`
- `GET /formly-form/public/forms/:id`
- `POST /formly-form/public/answers`

## Host minimo Angular

Para validar una integracion antes de publicar en npm, crea una app Angular limpia, instala esta libreria junto con `formly-form-viewer-material`, configura `FormlyUtilsModule.forRoot(...)` y abre un formulario publicado. Esa prueba confirma que la app host no depende del editor de Form Builder ni de rutas internas del proyecto.

## Publicacion npm

Publica desde `dist/formly-form-utils`, no desde la raiz del repo. La raiz contiene el proyecto de desarrollo; el paquete consumible lo genera `npm run build`.

```bash
npm run build
cd dist/formly-form-utils
npm publish --access public
```

## Separacion de responsabilidades

Esta libreria no necesita credenciales ni URL directa de CouchDB porque las respuestas se envian al backend y el backend se encarga de persistirlas. Tampoco necesita credenciales de MongoDB porque el catalogo y la definicion publica del formulario se consultan mediante endpoints publicos controlados. Por esa misma razon, los contratos antiguos `mongoDB` o `db-config` ya no forman parte de la configuracion esperada por una app host.
