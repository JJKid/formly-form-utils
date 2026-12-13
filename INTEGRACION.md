# Integrar el catálogo y el envío público

La entrada `formly-form-utils/browser` exporta los servicios Angular. La entrada `formly-form-utils/core` expone contratos y la función de identificación del destino. La entrada `formly-form-utils/server` se carga únicamente en el proceso Node. El ejemplo usa las versiones locales de Angular 22, Formly 11 y Material 1.1.

## Servidor de la aplicación

Montar la integración después de un lector JSON de Express. Configurar las variables en el proceso del servidor. FORMS_URL identifica la API pública y termina en /formly-form/public/. En producción utilizar HTTPS.

```js
const {createFormsGateway} = require('formly-form-utils/server');
app.use('/fb/formly-form/public', express.json({limit:'2mb'}), createFormsGateway({
  baseUrl: process.env.FORMS_URL,
  appId: process.env.FORMS_APP,
  bootstrapToken: process.env.FORMS_BOOTSTRAP
}));
```

Una instancia comparte la renovación entre solicitudes concurrentes. Al reiniciar usa la clave inicial vigente. La rotación conserva la fecha límite. El servidor expone únicamente manifiesto, catálogo, apertura, intercambio de código, definición y entrega. Las operaciones de administración se realizan en Form Builder.

## Navegador Angular

Registrar HttpClient y esta configuración una vez en el arranque de la aplicación.

```ts
import {FormlyUtilsModule, FormCatalogService, FormAnswersService} from 'formly-form-utils/browser';

FormlyUtilsModule.forRoot({
  bff: {apiBaseUrl:'/fb', serverManagedCatalog:true, publicFormAccessSessionStorage:'session'},
  storage: {localAnswersStoreName:'answers',localFormsCatalogStoreName:'catalog'}
})
```

Con las instancias inyectadas de FormCatalogService y FormAnswersService, consultar y abrir con el servicio de catálogo.

```ts
const items = await catalogService.fetchCatalog({});
const {definition, accessSession} = await catalogService.loadFormDefinitionWithAccess(id, entryCode);
```

Entregar definition.formlyFields al visor mediante fields. Conservar la sesión junto a la definición de esa captura. Al recibir submitForm ejecutar lo siguiente.

```ts
const result = await answersService.submit(id, model, accessSession, definition.formlyFields);
const delivery$ = answersService.deliveryFor(result.localId);
```

Mostrar el estado synced solo cuando exista confirmación. La biblioteca persiste primero, reintenta al recuperar red y conserva la identidad de los envíos de resultado incierto. Un permiso expirado o revocado puede requerir intervención. Para abrir sin red, descargar el cuestionario antes de desconectar y mantener válida la sesión de lectura.

## Persistencia

En la configuración storage, indica localAnswersStoreName y localFormsCatalogStoreName. Si omites storage.adapter se utiliza PouchDB. Se conserva la clave pouchDB para instalaciones anteriores. Para otro proveedor, implementa StorageAdapter de formly-form-utils/core. open(nombre) devuelve un DocumentStore con read, write, remove, entries, close y compact opcional. Cada entrada tiene una clave, una revisión opaca y un valor. La escritura y el borrado deben comprobar la revisión y rechazar los conflictos con StorageConflict. Separa los almacenes de cada aplicación.

Después de compilar, ejecuta node tests/storage-memory.mjs desde la raíz de formly-form-utils. El proveedor de prueba se implementa con Map. Prueba el catálogo y la cola con acuse HTTP simulado. La memoria se pierde al cerrar la aplicación, por lo que esta configuración solo se usa en pruebas.

## Prueba del servidor

Ejecutar `node --test server/gateway.test.cjs` desde la raíz. Las pruebas cubren la renovación concurrente y el bloqueo de la ruta de credenciales desde el navegador.
