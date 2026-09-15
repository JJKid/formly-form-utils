# Integracion de runtime Formly

## Rol de cada pieza

- `formly-form-viewer-material`: renderiza el formulario.
- `formly-form-utils`: lee catalogo, abre formularios, guarda local y sincroniza respuestas.
- `form-builder-server`: valida tokens, expone el manifiesto y persiste respuestas.

## Configuracion minima

```ts
FormlyUtilsModule.forRoot({
  pouchDB: {
    localAnswersStoreName: 'guest-answers',
    localFormsCatalogStoreName: 'guest-catalog',
  },
  bff: {
    apiBaseUrl: 'http://localhost:3000',
    consumerAppId: 'buzonPuma',
    catalogBootstrapToken: 'replace-with-issued-catalog-bootstrap-token',
    publicCatalogTokenStorage: 'local',
    publicFormAccessSessionStorage: 'session',
  },
  auth: {
    authStrategy: 'none',
    requestCredentialsPolicy: 'omit',
  },
})
```

La primera renovación envía `{ catalogBootstrapToken }`. El servidor entrega un `catalogAccessToken` breve y un `catalogRefreshToken` rotatorio. La biblioteca guarda el segundo; las siguientes renovaciones envían `{ catalogRefreshToken }` y guardan su reemplazo. El valor inicial de la configuración no se modifica. No se envían ambos campos juntos ni se usa el token de catálogo para editar o enviar respuestas.

## Manifiesto

La libreria obtiene las rutas publicas desde:

```http
GET /formly-form/public/runtime-manifest
```

El manifiesto debe devolver:

```ts
{
  version: '1.0',
  endpoints: {
    renewCatalogAccess: '/formly-form/public/apps/:consumerAppId/catalog-token/renew',
    listPublishedForms: '/formly-form/public/catalog',
    openPublishedForm: '/formly-form/public/catalog/forms/:id/open',
    exchangeSharedLinkCode: '/formly-form/public/access/exchange',
    getFormDefinition: '/formly-form/public/forms/:id',
    submitFormAnswers: '/formly-form/public/answers'
  }
}
```

Si una instalacion necesita rutas distintas, puede exponer otro manifiesto compatible o configurar `publicRuntimeEndpoints` de forma explicita.

`mongoDB` y `db-config` no son contrato publico de esta libreria.
