# TurnoLavado

Aplicativo de reservas para lavaderos de vehículos. Los clientes entran por Telegram, eligen servicio y vehículo, ven horarios y tarifas en pesos colombianos, reservan y pagan. Los empleados atienden la agenda desde la Mini App. Dueños y administradores gestionan catálogo, personal, horarios, capacidad, auditoría y reportes PDF.

## Ejecutar con Docker Compose

Se necesita Docker con contenedores Linux y el complemento Compose. Los scripts de configuración se ejecutan con Node.js 20 o superior. Descomprime el proyecto y trabaja desde la carpeta que contiene compose.yaml.

1. Ejecuta `node scripts/configure.js`. Crea un archivo .env y genera claves aleatorias para sesiones, servicios y base de datos.
2. Crea el bot en BotFather. En .env configura BOT_TOKEN, TELEGRAM_URL (enlace https://t.me/ seguido del nombre del bot) y PUBLIC_URL (origen HTTPS de tu gateway, sin barra final). Configura el dominio de la Mini App en BotFather. La URL pública debe enrutar al puerto local 8080 conservando la ruta y el cuerpo de las peticiones.
3. Para probar pagos, configura STRIPE_SECRET de prueba. En Stripe registra el endpoint `https://TU-DOMINIO/api/v1/payments/webhook` y guarda su secreto de firma en STRIPE_WEBHOOK_SECRET. Selecciona checkout.session.completed, checkout.session.expired, checkout.session.async_payment_succeeded y checkout.session.async_payment_failed.
4. Ejecuta estos comandos desde la raíz del proyecto.

```sh
node scripts/runtime-env.js
docker compose up --build -d
docker compose ps
docker compose logs --tail 40 migrate gateway bot notification
node scripts/register.js
```

El gateway escucha en 127.0.0.1:8080. La documentación interactiva está en /docs y el contrato OpenAPI en /openapi.json. La Mini App se sirve en /app/. Para renovar la configuración después de editar .env, vuelve a generar .env.runtime y ejecuta `docker compose up -d`. `docker compose down` detiene la instalación conservando los volúmenes.

## Primer recorrido

1. El dueño abre el chat privado del bot, envía /start, pulsa **Crear lavadero**, escribe el nombre y acepta el aviso. Recibe el enlace de invitación de su establecimiento.
2. En /menu abre **Administración e informes**, selecciona **Administrar** y agrega un servicio con duración. Asigna una tarifa por vehículo. En **Horarios y capacidad**, configura al menos el día de la semana que vas a probar, con puestos y operarios positivos. Un negocio nuevo empieza sin horarios y sin tarifas.
3. El cliente entra por el enlace, acepta el tratamiento de datos y envía /reservar. Selecciona vehículo, servicio, fecha y hora, escribe la placa y confirma el precio. El botón de pago abre Stripe Checkout. La confirmación del pago la registra el webhook firmado.
4. Para dar acceso a un empleado que ya entró al lavadero, cambia su rol en **Usuarios y permisos**. Para invitarlo de antemano, agrégalo por ID numérico de Telegram y comparte el enlace del lavadero. El usuario puede ver su propio ID en **Privacidad**. El empleado abre **Agenda** y registra el avance de la cita.
5. /mis_reservas permite pagar o cancelar. La Mini App permite reprogramar, consultar los datos propios y corregirlos o suprimirlos. /reportes genera un PDF para el período elegido o activa el informe mensual. /audit consulta las últimas acciones.

## Decisiones operativas

- Los intervalos de inicio se ofrecen cada 15 minutos. La duración y el precio se configuran por servicio y la tarifa por tipo de vehículo. La zona horaria es America/Bogota.
- La capacidad simultánea es puestos × operarios. El cierre de una franja durante una cita bloquea esa hora de inicio. Un cliente puede reservar varios vehículos a la vez, dentro de la capacidad.
- La cancelación exactamente una hora antes tiene penalización cero. Dentro de la última hora se aplica el 20 %. La cita cancelada libera capacidad inmediatamente y conserva el historial. Si ya se pagó, la conciliación solicita la devolución correspondiente.
- La aplicación permite confirmación manual por personal, además de la confirmación automática con pago. El estado financiero se mantiene en la tabla de pagos.
- El primer dueño crea su negocio mediante el bot autenticado. Cada incorporación posterior usa el identificador del establecimiento. La identidad de la Mini App se valida con la firma de Telegram.
- El equipo del establecimiento registra ante la SIC los incidentes que correspondan e incorpora el radicado a la Mini App. Antes de operar se deben incorporar los datos y canales de contacto del responsable real al aviso de tratamiento mediante LEGAL_NOTICE o el valor legalNotice del chart. Cambiar el aviso requiere renovar el consentimiento.

## Pruebas

```sh
npm ci
npm run contracts
npm test -- --coverage
npm run local
npm run pact
npm run integration
```

Jest prueba reglas, usuarios, aislamiento, creación y reprogramación, API HTTP, cambios de rol, bot, webhook de pago, conciliación, informes y notificaciones. Las pruebas locales aplican las migraciones SQL a PGlite con un rol sin privilegios. Los servicios de terceros usan dobles de prueba. La integración con Testcontainers utiliza PostgreSQL y Kafka reales y necesita Docker. Para repetir solo la prueba de concurrencia en una base PostgreSQL **nueva y exclusiva para pruebas**, define TEST_MIGRATION_URL (rol de migración con permiso para crear roles) y ejecuta `node --test tests/integration.mjs`. La suite crea el rol de pruebas lavadero_app.

Los contratos Pact se escriben en el directorio temporal del sistema o en PACT_DIR. La prueba de carga de disponibilidad se ejecuta en staging con `k6 run tests/load.js`, definiendo AVAILABILITY_URL con los parámetros de fecha, servicio y vehículo y ACCESS_TOKEN con un JWT vigente. El escenario usa 200 solicitudes/s y umbral p99 de 2 s. El escenario tests/concurrent-users.js sube gradualmente hasta 10.000 usuarios virtuales. La entrega incluye los resultados locales en docs/verificacion.md. El flujo manual de GitHub Actions incluye revisión pasiva con ZAP contra la variable STAGING_URL.

## Kubernetes y observabilidad

El chart helm/turnolavado crea diez Deployments, Services, autoscaling, probes, Ingress TLS y una migración Flyway previa al despliegue. Configura un clúster con Ingress Controller, Metrics Server y un certificado en el Secret turnolavado-tls. Usa PostgreSQL, Kafka, Redis y almacenamiento compatible con S3 accesibles desde el namespace. Para producción prepara cifrado, copias de seguridad y un broker redundante. La configuración detallada está en docs/arquitectura.md.

1. Crea el namespace lavaderos, una base nueva y el login lavadero_app sin superusuario ni BYPASSRLS. El job de Flyway aplica las migraciones con un usuario distinto. Crea el Secret turnolavado-migrations con FLYWAY_URL (JDBC), FLYWAY_USER y FLYWAY_PASSWORD.
2. Genera .env.runtime con endpoints del entorno. Crea el Secret del runtime con `kubectl -n lavaderos create secret generic turnolavado-env --from-env-file=.env.runtime`. El endpoint HTTP interno del bot es http://gateway:8080/api/v1. NOTIFICATION_GRPC apunta a notification:50051. Configura KAFKA_REPLICATION según el clúster.
3. Publica la imagen en tu registro y ejecuta `helm upgrade --install turnolavado helm/turnolavado -n lavaderos --set image=REGISTRO/turnolavado:VERSION --set host=TU-DOMINIO --atomic`. El workflow ci.yml puede publicar en GHCR desde main y desplegar si configuraste el secreto KUBE_CONFIG en base64 y PUBLIC_HOST. Mantén las variables secretas en el entorno de despliegue.
4. Registra el webhook en el origen HTTPS definitivo. Para habilitar trazas configura OTEL_EXPORTER_OTLP_ENDPOINT. Cada servicio expone /metrics, /health y /ready. En Compose se puede añadir Prometheus y el colector con `docker compose -f compose.yaml -f compose.observability.yaml up -d` usando el endpoint OTLP http://collector:4318. La disponibilidad mensual y la latencia de producción se miden en el entorno desplegado.

## Organización

| Directorio | Contenido |
| --- | --- |
| src | Contratos, reglas y adaptadores de los diez procesos |
| miniapp | Agenda, administración, informes y privacidad en Telegram |
| db/migration | Migraciones Flyway y políticas RLS |
| contracts | OpenAPI generado y operaciones del cliente del bot |
| proto | Contrato gRPC para consultar la entrega de avisos |
| helm, observability | Despliegue, métricas y trazas |
| tests | Pruebas de dominio, Telegram, HTTP, Pact, PostgreSQL, Kafka y carga |
| docs | Decisiones de arquitectura y verificación de la entrega |

