# formly-form-utils

[English](README.md) | Español

Biblioteca Angular con operaciones compartidas para obtener publicaciones, solicitar permisos temporales, guardar respuestas localmente y coordinar su envío al backend. La aplicación utiliza estas operaciones junto con un visor Formly; el backend comprueba la autorización y confirma qué respuestas aceptó.

## Compatibilidad

| Paquete | Version compatible |
| --- | --- |
| formly-form-utils | 2.0.0 |
| Angular | ^20.3.31 / ^22.3.2 |
| @ngx-formly/core | ^7.1.0 / ^11.2.0 |
| RxJS | ~7.8.0 |
| TypeScript del proyecto | 5.9.3 |
| zone.js | ~0.15.1 |
| PouchDB | ^9.0.0 |

Esta tabla describe el código preparado para la versión 2.0.0, todavía sin publicar en npm. Las integraciones locales se verifican instalando el paquete `.tgz` generado con `npm pack ./dist/formly-form-utils`, sin importar archivos fuente de la biblioteca.

## Responsabilidad

- leer catalogo publico protegido
- abrir formularios publicados por link compartible con `entryCode`
- cachear catalogo o formularios si aplica
- guardar respuestas en PouchDB local
- sincronizar respuestas con el backend
- exponer estado observable de catalogo y sincronizacion

## Contrato que inyecta la app host

Configure únicamente los recorridos que ofrece su aplicación:

- **Sólo abrir enlaces:** omita `catalogBootstrapToken`; el `entryCode` del enlace permite solicitar el permiso del formulario. No se solicita acceso al catálogo.
- **Mostrar catálogo y abrir enlaces:** configure `catalogBootstrapToken`, como en el ejemplo. La biblioteca sólo lo intercambia al solicitar el catálogo; un enlace conserva su propio permiso.

La aplicación indica la URL base y su identificador; la biblioteca obtiene las rutas del manifiesto de ejecución. No copie todos los endpoints en su configuración. Los vencimientos de los permisos los determina el servidor; la biblioteca utiliza los recibidos, no los amplía con una opción local. La selección de almacenamiento y los ajustes particulares de rutas son configuración avanzada.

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

## Flujo publico actual

1. la app host consulta el manifiesto publico de rutas
2. en el primer acceso al catálogo, intercambia `catalogBootstrapToken` por un `catalogAccessToken` breve y un `catalogRefreshToken` rotatorio
3. pide el catalogo con `Authorization: Bearer catalogAccessToken`
4. abre un formulario desde catalogo o intercambia un `entryCode` de link compartible
5. recibe una `PublicFormAccessSession` con un permiso de lectura y otro de envío, sus vencimientos y el origen del acceso (`catalog` o `shared-link`)
6. pide la definición Formly con `Authorization: Bearer <accessSession.formReadToken>`
7. guarda las respuestas localmente y las envía al backend con `responseSubmissionToken`; sólo una confirmación individual permite marcarlas como entregadas

Al recargar la pantalla, `resumeFormAccess()` reutiliza el permiso vigente guardado para ese formulario. Un acceso por enlace no se convierte en acceso por catálogo. La descarga para uso sin conexión guarda la definición con sus campos; guardar sólo los datos del catálogo no permite ejecutar el formulario. Para abrirlo sin conexión también debe existir un permiso de lectura local vigente.

Para una pantalla de captura, carga y conserva juntos la definición y el permiso usado para leerla:

```ts
const { definition, accessSession } =
  await catalog.loadFormDefinitionWithAccess(formId, entryCode);
// Muestra definition.formlyFields. Guarda/envía esta captura con
// accessSession.responseSubmissionToken y definition.publicationVersionId.
```

Conserva ese par mientras la pantalla esté abierta; no vuelvas a consultar el permiso de la caché al enviar. Otra apertura puede reemplazarlo por el de una publicación nueva. La carga rechaza versiones diferentes, también sin conexión, y guarda en caché sólo la definición, nunca sus permisos. Una captura pendiente sólo puede renovar un permiso de catálogo no utilizado para su versión original; ante un conflicto conserva los valores y el `localId`.

La primera renovación envía `{ "catalogBootstrapToken": "<token-configurado>" }`; las siguientes envían `{ "catalogRefreshToken": "<token-guardado>" }`. La biblioteca guarda el reemplazo rotatorio, sin sobrescribir el valor inicial configurado. El backend rechaza ambos campos juntos o una credencial bajo el nombre equivocado. Permiten acceder al catálogo público aprobado, no editar ni entrar a bases; la configuración del navegador no es un almacén secreto.

## Aislamiento y conservación de capturas locales

Las colas, los catálogos y las credenciales se separan por URL normalizada de API y aplicación consumidora. Cambiar ese contexto exige recrear un servicio de respuestas/catálogo ya abierto, normalmente recargando la aplicación. Las bases antiguas sin contexto permanecen intactas: sus capturas no se migran ni se envían automáticamente al destino nuevo. Recuperarlas requiere una decisión explícita y verificada sobre su destino.

Se conserva una captura durable por formulario y permiso de envío. `getPublicCapture(formId, responseSubmissionToken)` recupera su recibo tras recargar; guardar otra vez no reemplaza la respuesta anterior ni crea otro `localId`. Debe reintentarse la sincronización de esa captura; una respuesta nueva requiere otro acceso. Los cuerpos confirmados se conservan al menos siete días desde `syncedAt`; el mantenimiento posterior retira sólo esos cuerpos y mantiene sus recibos. Compacta las revisiones anteriores antes de marcar la limpieza como terminada y reintenta si la compactación falla. No elimina capturas pendientes, inciertas, con fecha inválida o sin confirmación individual. El estado de sincronización informa cuándo se retiraron cuerpos confirmados.

## Endpoints esperados

- `GET /formly-form/public/runtime-manifest`
- `POST /formly-form/public/apps/:consumerAppId/catalog-token/renew`
- `GET /formly-form/public/catalog`
- `POST /formly-form/public/catalog/forms/:id/open`
- `POST /formly-form/public/access/exchange`
- `GET /formly-form/public/forms/:id`
- `POST /formly-form/public/answers`

## Host minimo Angular

Para validar una integracion antes de publicar en npm, crea una app Angular limpia, instala esta libreria junto con `formly-form-viewer-material` desde los archivos de paquete preparados, configura `FormlyUtilsModule.forRoot(...)` y abre un formulario publicado. Esa prueba confirma que la app host no depende del editor de Form Builder ni de rutas internas del proyecto.

## Publicacion npm

**La publicación está pausada.** Los siguientes comandos corresponden a la futura publicación autorizada, no a un paso requerido para levantar el proyecto. Publica desde `dist/formly-form-utils`, no desde la raiz del repo. La raiz contiene el proyecto de desarrollo; el paquete consumible lo genera `npm run build`.

```bash
npm run build
cd dist/formly-form-utils
npm publish --access public
```

## Separacion de responsabilidades

Esta biblioteca no necesita credenciales ni URL directa de CouchDB: envía las respuestas al backend, que las persiste. Tampoco necesita credenciales de MongoDB, porque obtiene el catálogo y la definición del formulario mediante la API. Solicitar y conservar un permiso no sustituye su verificación: el backend decide si permite leer el formulario o aceptar una captura.
