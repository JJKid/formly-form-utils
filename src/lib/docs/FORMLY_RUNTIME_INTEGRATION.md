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
    initialCatalogRefreshToken: 'replace-with-issued-catalog-refresh-token',
    publicCatalogTokenStorage: 'local',
    publicFormAccessSessionStorage: 'session',
  },
  auth: {
    authStrategy: 'none',
    requestCredentialsPolicy: 'omit',
  },
})
```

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
