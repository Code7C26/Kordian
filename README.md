# 🏵️ Kordian 
Desarrollo de software y soluciones 

Slogan: **Tecnología que crece con vos.**

<p align="center">
  <img src="assets/Kordian/flor.gif">
</p>

---
# 🛒 Ar-Price 

Slogan: **Ahorrar no es suerte, es información.**

<p align="center">
  <img src="assets/Ar-Price/avion.gif">
</p>

## Descripción del Proyecto
**Ar-Price** es una aplicación multiplataforma (Web y Mobile) diseñada para optimizar la economía del hogar mediante la comparación de precios entre supermercados y comercios locales.

El sistema surge como respuesta a la falta de información centralizada y actualizada, que obliga a los consumidores a realizar comparaciones manuales en un contexto de alta inflación y variación constante de precios.

El proyecto fue desarrollado como Trabajo Final Integrador 2026, combinando:

- Ingeniería de software (Backend y Frontend)
- Diseño UX/UI accesible e intuitivo
- Gestión de bases de datos relacionales
- Análisis de datos comerciales para la toma de decisiones

Incluye:
- Buscador inteligente de productos
- Comparador de precios entre comercios
- Panel administrativo para negocios
- Sistema de alertas y favoritos
- Base para actualización automática de precios

## Crear la APK para Android

Se necesita Node.js, Java 21 y Android SDK con Android SDK Platform 36.

1. Instalar las dependencias del proyecto con `npm ci`.
2. Ejecutar `npm run android:build` desde la carpeta raíz.
3. La APK de depuración se genera en
   `android/app/build/outputs/apk/debug/Ar-Price.apk`. Para preparar la descarga,
   copiarla en `apks/Ar-Price.apk`.

Para publicar la APK, crear una release de GitHub con la etiqueta `v1.0.2` y
adjuntar `apks/Ar-Price.apk` con ese mismo nombre. El QR de descarga apunta al
archivo `Ar-Price.apk` de la última release publicada:

![QR para descargar Ar-Price](./Ar-Price-v1.0.2-QR.svg)

Para abrir el proyecto nativo en Android Studio, ejecutar `npm run android:sync`
y luego `npm run android:open`. Para cambios posteriores en la aplicación web,
volver a ejecutar `npm run android:build` antes de instalar la APK.

## Despliegue del backend en Render

El archivo `render.yaml` configura la API como Render Blueprint. Al crear el
Blueprint, completar `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` con los
valores del proyecto Supabase, y también `SUPABASE_ANON_KEY` con la clave
pública anon. Render genera `ADMIN_SESSION_SECRET`. La clave de service role
se usa solo en el backend; nunca debe agregarse a variables `VITE_*`.

El health check de la API está disponible en `/health`. Antes del despliegue,
aplicar en Supabase las migraciones indicadas en
[`server/migrations/README.md`](./server/migrations/README.md).

### Traducción de nombres de productos

Los nombres de productos se traducen solo para mostrarlos en inglés; no se
guardan traducciones en Supabase. Para traducir nombres que todavía no estén en
el glosario local, configurar en el backend una instancia propia compatible con
LibreTranslate:

- `TRANSLATION_SERVICE_URL`: URL del endpoint `/translate`, accesible desde el
  servidor de AR-PRICE.
- `TRANSLATION_SERVICE_API_KEY`: clave opcional si la instancia la requiere.

Por ejemplo, si ambos servicios comparten una red Docker, la URL puede ser
`http://libretranslate:5000/translate`. En Render u otro hosting, usar la URL
privada o pública de la instancia que el backend pueda alcanzar. Reiniciar o
desplegar la API después de configurar las variables. Las traducciones se
almacenan en caché en memoria del backend y en el almacenamiento local del
navegador, no en la base de datos.

---

## Integrantes del Equipo

| Integrante | Rol | Descripción |
|------------|-----|-------------|
| **León Aliendo** | Backend Developer & Project Lead| Responsable de la lógica del sistema, planificación general y supervisión del desarrollo.|
| **Hernán Berenguer** |  Frontend Developer & UI Designer | Encargado del diseño visual, experiencia de usuario e implementación del frontend. |
| **Matias Moreno** | Backend Developer & Data Architect | Responsable de la arquitectura de datos, desarrollo web y optimización del sistema. |

**Marca del equipo:** *Kordian*  
Inspirado en la resistencia, adaptabilidad y construcción de soluciones tecnológicas escalables.

---

## Problemática

- Información de precios dispersa entre múltiples comercios
- Alta volatilidad de precios debido a inflación y promociones
- Comparación manual lenta e ineficiente
- Falta de herramientas locales que integren distintos rubros

Además, los comercios locales tienen baja visibilidad digital y pocas herramientas para competir en igualdad de condiciones.

---

## Solución Propuesta

Ar-Price plantea un ecosistema digital integrado que conecta a los usuarios con la oferta de los comercios cercanos de manera clara y eficiente.

### Para Usuarios
- Buscador con filtros por rubro, precio y ubicación
- Visualización de productos con nombre, precio y comercio
- Comparación directa entre productos similares
- Sistema de alertas de precio y favoritos
- Interfaz simple y orientada a resultados rápidos

### Para Comercios y Administradores
- Panel de gestión para carga de productos, precios y promociones
- Administración de stock y sucursales
- Base para análisis de tendencias de mercado

---

## Proyección y Escalabilidad

- Implementación de web scraping y APIs para actualización automática
- Incorporación de cupones de descuento
- Alertas personalizadas
- Expansión a múltiples ciudades y rubros
- Integración con otras plataformas digitales

---

## Tecnologías Utilizadas


### Backend:
- Python + Django

### Base de Datos:
- SQL (MySQL / PostgreSQL)

### Frontend:
- HTML, CSS, JavaScript

### Otras:
- API REST
- Dashboard de monitoreo comercial

---

## Cómo Usar el Sistema (MVP) – Ar-Price
Esta sección ofrece una visión general y simplificada del uso de la aplicación tanto para los compradores como para los administradores y comerciantes. Para instrucciones paso a paso y pantallas detalladas, consultar el Manual de Usuario incluido en la carpeta `/docs/manual_usuario`.

### 1. Usuario Final (Cliente / Familia)
El usuario puede acceder a información pública para comparar precios o registrarse para habilitar funciones de ahorro personalizadas. El flujo principal es:

🔹 **Navegar la información pública**
* Consultar productos, categorías y comercios (supermercados, ferreterías, farmacias) desde la pantalla principal.
* Utilizar la barra de búsqueda rápida para ingresar el nombre de un artículo y encontrarlo al instante.
* Visualizar de forma clara la lista de resultados con los diferentes locales que venden el producto, identificando el menor valor y la diferencia de precios expresada en porcentaje.
* Usar filtros de rubros, precios o categorías, y ordenar el listado de menor a mayor costo para priorizar el ahorro.

🔹 **Usar el Mapa Interactivo**
* Visualizar la ubicación geográfica de los distintos negocios y sucursales físicas sobre el mapa interactivo.
* Seleccionar un comercio en el mapa para conocer su dirección exacta y revisar su catálogo de ofertas vigentes.
* Utilizar la función "Mi ubicación" (si el GPS está activado) para centrar el mapa y detectar los locales comerciales más cercanos dentro de tu rango.

🔹 **Planificar la Compra (Armar Lista de Ahorro)**
* Ingresar los productos requeridos agregándolos a la lista de compras integrada en la plataforma.
* Recibir de forma automática el cálculo comparativo que muestra cuánto costaría la lista completa en cada supermercado o negocio.
* Visualizar la combinación óptima de locales que ofrece el mayor ahorro para el presupuesto del hogar.

🔹 **Enviar un Reporte o Alerta (usuarios registrados)**
* Seleccionar un artículo y el comercio correspondiente en la pantalla de detalles.
* Indicar si un precio se encuentra desactualizado, es incorrecto o si el producto no cuenta con stock disponible en la góndola física.
* Escribir un comentario breve y enviar el reporte para que sea revisado por el administrador, contribuyendo a mantener los datos reales y confiables.

### 2. Administradores y Comercios (B2B)
Los administradores del sistema y los dueños de negocios locales acceden al panel de gestión correspondiente para mantener el ecosistema de información actualizado.

🔹 **Iniciar sesión con rol autorizado**
* Al iniciar sesión se habilita el acceso exclusivo al "Panel para Comercios" (comerciantes registrados) o al "Panel de Gestión Administrativa" (equipo Kordian).

🔹 **Gestionar información del sistema**
* **Comercios:** Registrar el establecimiento local para ganar visibilidad ante los clientes. Cargar, modificar y eliminar productos de su propio catálogo, ingresando precios y vigencia de las ofertas en tiempo real.
* **Administradores:** Gestionar y editar categorías para organizar adecuadamente el menú de navegación. Cargar comercios y productos de forma manual para asegurar la base de datos inicial de la plataforma. Modificar o actualizar precios de forma manual o automática.
* **Moderación:** Eliminar productos incorrectos, falsos o con información errónea para resguardar la calidad y veracidad del sistema.

🔹 **Consultar estadísticas y reportes**
* Validar y aprobar formalmente las cuentas de los nuevos comercios registrados en la plataforma para evitar fraudes comerciales.
* Revisar los reportes de inconsistencias de precios enviados por la comunidad de usuarios y actualizar de inmediato los estados en la base de datos.
* Monitorear las tendencias de precios en el mercado local y el volumen de búsquedas de los consumidores para la toma de decisiones comerciales.

---

## Capturas del Sistema

<p align="center">
  <img src="assets/screenshots/1.png" alt="Buscador de precios">
</p>

<p align="center">
  <img src="assets/screenshots/2.png" alt="Filtros y categorías">
</p>

<p align="center">
  <img src="assets/screenshots/3.png" alt="Categorías Principales y Ofertas">
</p>

<p align="center">
  <img src="assets/screenshots/4.png" alt="Productos">
</p>

<p align="center">
  <img src="assets/screenshots/Comparar.png" alt="Comparar Precios">
</p>

<p align="center">
  <img src="assets/screenshots/historial_precios.png" alt="Comparar Precios">
</p>

<p align="center">
  <img src="assets/screenshots/5.png" alt="Canasta de Compras">
</p>

<p align="center">
  <img src="assets/screenshots/6.png" alt="Pie de página">
</p>

---

## Video Publicitario
- [Spot Publicitario](https://www.instagram.com/p/De9Li5PgqFI/)

---

## Funcionalidades Clave

- Barra de búsqueda con filtros avanzados
- Comparación de precios con cálculo de diferencias porcentuales
- Sistema de carga de precios manual y automática
- Panel administrativo para comercios

---

## Valor del Proyecto

- Promueve la transparencia en el mercado
- Fomenta la competencia entre comercios locales
- Reduce el impacto de la inflación en el ahorro familiar
- Digitaliza la relación entre negocios y consumidores

---

## Enlaces

- [Informe Proyecto](/docs/Informe_final.pdf)
- [Manual de usuario](/docs/manual_usuario/Manual_usuario_Kordian.pdf)
- [Tablero Kanban](https://github.com/orgs/Code7C26/projects/8)
- [Instagram](https://www.instagram.com/kordian_empresa?igsi=ZDNlZDc0MzIxNw==)
- [GitHub](https://github.com/Code7C26/Kordian)

---

## Autor

Equipo Kordian
Trabajo Final Integrador – 2026
