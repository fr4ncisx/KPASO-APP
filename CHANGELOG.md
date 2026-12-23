# Registro de cambios

## 0.9.0 — Puerta de producción — sin publicar

- Acota adquisición, ejecución y bloqueos SQL; aplica plazos HTTP, cancela transacciones activas y rechaza trabajo tardío.
- Limita la espera del cliente incluido el JSON, conserva publicaciones inciertas y evita reenvíos automáticos.
- Deduplica publicaciones por UUID y huella normalizada en una transacción; conserva cuotas y purga el registro con el aviso.
- Admite 512 conexiones SSE y 450 por IP, agrupa refrescos, pausa notificaciones ocultas y distribuye reconexiones.
- Prepara imágenes compiladas, gateway con Host explícito, roles separados, secretos montados y copias excluyendo datos privados.
- Añade QA Docker efímera, restauración aislada y evaluador de 200 sesiones/400 pestañas. Las corridas abreviadas no acreditan el perfil completo ni el comportamiento de proveedores reales.
- Mantiene bloqueada la apertura hasta cerrar identidad/correo reales, operación desatendida, copias independientes, accesibilidad manual y evidencia completa de capacidad.

## 0.8.1 — Formatos visuales — sin publicar

- Publica únicamente WebP para imágenes raster propias y SVG para marca y gráficos escalables; el favicon usa SVG.
- Convierte las referencias raster sin pérdida, conserva los originales y añade controles de formato.
- Difiere la integración externa de Google/correo y completa el corpus independiente de Gemini: 99/100 en tres rondas y 20/20 críticos por ronda, con reanudaciones registradas.

## 0.8.0 — Google y código por correo — sin publicar

- Sustituye Keycloak por Google OIDC directo y comprobación de correo previa al acceso; envío simulado solo en pruebas, proveedor real pendiente.
- Emite JWT de cinco minutos y refresh token rotatorio con revocación por reutilización, cookies HttpOnly y autorización consultada en servidor.
- Añade desafío vinculado al navegador, cinco intentos, cinco minutos de validez y límite de emisión por identidad; conserva sesiones revocables y plazos absolutos.
- Retira servicios, aprovisionamiento y pruebas específicos de Keycloak; conserva sus datos locales y la evidencia histórica, sin migrar roles por email.
- Añade recorridos Chromium/API/PostGIS reales para publicación, participación, respuesta perdida y corrección auditada visible por SSE.
- Añade regresión optativa Firefox/WebKit y corpus de gravedad independiente; su medición real queda parcial y pendiente por indicación del usuario tras HTTP 429.
- Actualiza cross-spawn y fast-uri dentro de rangos compatibles para corregir nueve avisos de dependencias; quedan dos moderados de minimatch en la cadena de lint, documentados en QA.

## 0.7.0 — Gravedad estimada y continuidad — sin publicar

- Amplía la revisión obligatoria de Gemini para estimar gravedad mediante título y categoría, con cinco niveles y sin verificar el hecho.
- Sustituye el color por concentración por zonas de gravedad; conserva conteos, privacidad espacial y nivel máximo de cada agrupación.
- Añade correcciones protegidas con motivo, auditoría, retención y actualización SSE; los avisos anteriores quedan sin determinar mediante migración 014.
- Conserva borrador, resultado y envío al navegar; comparte filtros y explica el ajuste a 72 horas al volver al mapa.
- Añade espera con estrellas y mensajes, categoría explícita, acciones en vacíos y acceso a información durante recuperación.
- Corrige composición adaptable, ejes del listado, guía de vigencia, foco y pie; elimina referencias diagnósticas sintéticas.
- Añade corpus de 100 casos y `bun run test:severity`; la evaluación real depende de credenciales QA configuradas.



## Refinamiento de consulta — sin publicar

- Resumen de tres avisos, composición apilada hasta 1.199 px y categorías equilibradas.
- Iconos de contexto sin superficie opaca, objetivo de 44 px y calor visible detrás.
- Geolocalización denegada con alternativa manual y contador de moderación con singular correcto.
- Las señales de vigencia se presentan como reacciones sociales («Sigue» / «Ya pasó»), con selección persistente y sin confirmación transaccional visible.
- Los límites de reacciones se muestran una vez sobre el listado, afectan a todas las tarjetas y liberan todos los controles al terminar el plazo.
- La pausa global expresa el alcance en lenguaje directo, presenta minutos/segundos y cambia a confirmación al vencer.
- Reacciones y reporte comparten forma; el escritorio revela etiquetas al hover/foco y tablet/móvil mantienen los controles compactos.
- Reportar usa rojo suave al hover y la bandera centrada en su objetivo de 44 px, también cuando se expande.
- Skeletons para la carga inicial del feed, los avisos del popup y la cola autorizada; no reemplazan datos visibles ni simulan el mapa.
- Sin cambios de marca, datos, API o dependencias.
## Sin publicar — Identidad y rediseño de KPASÓ

- Separa `viewBounds` de navegación de `bounds` municipales para enfocar cada núcleo poblado sin alejarse a todo el campo o las islas. Ajusta las nueve localidades, conserva el traslado suave y mantiene intacta la validación territorial.

- Encadra automáticamente la localidad elegida con traslado suave y zoom según su cobertura y el tamaño del mapa; respeta movimiento reducido y conserva los demás filtros. «Todas» muestra la cobertura conjunta. El catálogo API añade `bounds` públicos derivados del IGN, sin migraciones ni coordenadas de avisos.

- Añade Inundaciones (`flooding`) con gota en filtros y contexto del mapa, compatible con publicación, listado, conteos y moderación. La migración 012 conserva las categorías y registros anteriores. Unifica «Tipo de aviso» y sustituye «Varios temas» por «Distintas categorías».

- Elimina la interpolación adicional de 300 ms del radio al aplicar otra resolución del calor y del área de clic; mantiene el zoom animado. La verificación mide el radio del primer frame, separado de red y del estado `idle` del mapa base.

- Sustituye el icono por celda por referencias accesibles y escasas sobre concentraciones visibles: máximo ocho, menos en móvil, con separación de 144 px y controles despejados. Las referencias se ocultan durante el zoom y reaparecen después de aplicar la nueva capa, sin fundidos de símbolos anteriores. Los conteos y zonas clickeables se conservan completos.

- Acelera la actualización del calor con prefiltro espacial antes de agregar y sin compilación JIT en esa transacción; conserva los conteos de celdas en el borde. Elimina la espera fija de 250 ms después del movimiento y agrupa cambios del mismo ciclo sin retraso añadido.

- Fusiona el calor al alejarse mediante difusión continua por zoom y normalización del solapamiento; al acercarse separa las zonas de detalle.
- Incorpora `bun run db:seed:map`: 500.000 simulaciones reproducibles repartidas entre las nueve localidades, con preservación de IDs, votos y avisos ajenos al conjunto.
- Adelanta la paginación y usa prefiltros espaciales en el listado para mantener disponibles los avisos y popups con el dataset ampliado.

- Añade popup explorable únicamente por clic, toque y teclado con avisos reales de la zona; permite abrir su listado exacto. El hover no abre detalles ni hace consultas.
- Identifica cada concentración con un icono de categoría predominante o varios temas; mantiene un rango geográfico por resolución en lugar de encoger el círculo al acercarse.
- Guarda y muestra el alcance declarado del aviso, separado de su ubicación pública aproximada; los registros anteriores conservan alcance no indicado.
- Agrega zonas automáticamente al alejarse sin truncar conteos ni exigir zoom manual; corrige la escala de concentración relativa y mantiene halos circulares transparentes.

- La leyenda del mapa informa cuántos avisos agregados representa el encuadre y en cuántas zonas visibles se agrupan.

- Reestructura la consulta: filtros de ancho completo por encima de mapa y feed alineados; en móvil localidad/período comparten fila y el tema usa un selector compacto. La ayuda queda separada de mapa/avisos en el navbar.

- Integra cobertura y participación en el párrafo de inicio; retira la tarjeta verde «Entre vecinos» y su icono de confirmación.
- Anima con Motion la navegación pública a ayuda, privacidad, normas y regreso al mapa, sin recargar el documento; respeta movimiento reducido, modificadores e historial.

- Introduce el tema claro Confluencia, con cobalto funcional, tinta y superficies perla vinculadas al lettering; conserva los estados semánticos y la escala del mapa.
- Reorganiza el navbar junto al logo con ayuda accesible, explica la participación vecinal al inicio, une filtros y mapa, elimina el scroll interno del feed y compacta el footer. La variante móvil de temas se reemplaza después por el selector compacto descrito arriba.

- Aplica lettering «confluencia» de contornos propios a las cinco letras y la tilde de KPASÓ, tras estudiar construcción semántica, espaciado óptico y versiones compactas en fuentes primarias de diseño.
- Exporta el wordmark en color, negro y blanco, y deriva el favicon de su misma K. Los SVG no contienen texto de fuente ni letras rasterizadas.
- Retira Sora y la K independiente que acompañaba al nombre; conserva Manrope para la interfaz y los degradados de la marca.

- Rediseña KPASÓ como una app de pulso urbano: mapa protagonista, feed visual de avisos, tipografía sans y pantallas de error con identidad propia, según [la especificación de marca y arte](docs/09-identidad-y-direccion-de-arte.md).
- Usa el símbolo compacto en SVG y PNG como favicon; conserva los originales glass solo como referencias históricas, sin usos en producto.
- Quita la cápsula territorial del encabezado y conserva el nombre del filtro temporal para tecnologías de asistencia, sin mostrarlo como rótulo adicional.
- Aplica el sistema a mapa, avisos, publicación, páginas informativas, errores y moderación; conserva los contratos, la cartografía sin API key y las reglas de privacidad.
- Alinea los nombres de los tokens con sus funciones semánticas, elimina el título redundante en la lista y comprueba el uso sin mapa y el movimiento reducido.
- Presenta 24 h/72 h como opciones de radio mutuamente excluyentes; elimina el reinicio global y conserva el período al cambiar de tema.
- Envuelve los temas en varias filas al reducir el ancho y elimina las barras de scroll internas.
- Autoaloja Manrope Variable con Fontsource y licencia SIL OFL 1.1, sin solicitudes a servicios de fuentes externos.
- Ordena el estado vacío compacto en una fila de icono y texto, sin un segundo separador bajo la cabecera.
- Añade pruebas Playwright con fixtures para recorridos, errores y diseños a 320, 683, 768, 1024 y 1440 px. La revisión visual interna no requiere aprobación del usuario para continuar; KPASÓ sigue sin preparar para producción.
- Simplifica la publicación: el título resume qué pasó, incluye un ejemplo como placeholder y no exige una descripción; elimina la nota redundante sobre barrios. Conserva el contenido histórico hasta su vencimiento.
- Unifica las etiquetas flotantes del mapa con la interfaz clara, elimina radios de cápsula en acciones y usa Motion para cambios de vista y entradas breves del feed, respetando movimiento reducido.
- Ajusta el control para elegir el centro del mapa de publicación para que su etiqueta completa quepa en móvil.

## 0.6.3 — Contraste visual más suave

- Reduce la luminosidad del texto y desatura los bordes para suavizar la interfaz oscura, conservando el fondo negro, las superficies neutrales, el logo y los colores semánticos.
- Verifica los contrastes mínimos de texto, bordes y foco en el lienzo y las superficies.

## 0.6.2 — Superficies oscuras neutrales

- Reemplaza las superficies azuladas por `#111318` y `#191B20`, conserva el fondo negro y los colores semánticos aprobados.
- Añade una prueba de tokens que mide contraste mínimo para texto, bordes de controles y foco en ambas superficies.

## 0.6.1 — Refinamiento visual y de UX

- Amplía el mapa en la vista exclusiva y ajusta la altura del mapa y la lista al espacio y contenido disponibles.
- Aclara cuándo se muestra el barrio y abrevia los períodos con contexto accesible en filtros de mapa y lista.

## 0.6.0 — Desarrollo actual

- La API ofrece `GET /api/v1/stream` con notificaciones de publicaciones, votos y cambios de moderación confirmados, heartbeat de 25 segundos y límite de 100 conexiones por instancia.
- La aplicación mantiene una conexión SSE por pestaña, actualiza las consultas al abrir o recuperar la conexión y usa consultas HTTP cada 30 segundos mientras una pestaña visible está desconectada.
- La lista conserva su contenido durante las actualizaciones en segundo plano y descarta respuestas obsoletas; el mapa conserva el heatmap hasta recibir su reemplazo.

## 0.5.0 — Desarrollo anterior

- Se implementó el panel privado de moderación con cola paginada, conteos agregados, estados de aviso y decisiones con motivo explícito.
- La API protege la cola con sesión y allowlist activas; la respuesta no expone ubicación, reportantes ni datos de sesión.
- El panel borra la cola al vencer la sesión y confirma el foco en el estado de acceso restringido.

## 0.4.0 — Desarrollo anterior

- Se integró el formulario accesible de reportes con motivos predefinidos, confirmación privada y reintentos que conservan el motivo.
- La interfaz respeta `Retry-After` y actualiza la lista cuando el aviso deja de estar visible.

## 0.3.0 — Desarrollo anterior

- Se implementó `POST /api/v1/events/{id}/reports` con motivos permitidos, deduplicación por aviso y navegador, y límites por navegador e IP.
- Los reportes no ocultan avisos ni exponen motivos, conteos o datos de moderación; la purga programada sigue pendiente.
