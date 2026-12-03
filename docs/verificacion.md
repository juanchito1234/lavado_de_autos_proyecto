# Verificación de la entrega

| Verificación | Resultado observado |
| --- | --- |
| Suite Jest | 4 suites, 9 pruebas aprobadas. Cobertura de líneas del código en src de 89,06 %. Booking, catálogo, identidad, notificaciones, pagos, reportes y bot superaron individualmente el 80 %. |
| PostgreSQL 16 nativo | Se aplicaron las migraciones y se ejecutó la aplicación con el rol lavadero_app. Diez intentos concurrentes sobre la última plaza produjeron una reserva. La lectura entre negocios devolvió cero filas y PostgreSQL rechazó la escritura cruzada. |
| SQL local con PGlite | Se verificaron consentimiento de datos, usuarios, agenda, capacidad, reprogramación, cancelación, confirmación de pago, historial, PDF, supresión y radicación de incidentes. |
| Telegram y Stripe | Con sus APIs simuladas pasaron el recorrido del bot, Checkout, firma de webhook, reenvío del mismo evento, reintento ante fallo y solicitud de devolución. |
| Kafka 3.9 | Un broker local real recibió y entregó el evento al consumidor de prueba. |
| Pact | Tres contratos de consumo aprobados entre Booking, Payment y Notification. |
| Carga de disponibilidad | k6, un minuto a una tasa objetivo de 200 solicitudes/s y 300 usuarios virtuales preasignados. Se completaron 11.998 consultas con cero errores HTTP. Media 172,23 ms, p95 754,19 ms y p99 892,18 ms. |
| Dependencias de ejecución | npm audit --omit=dev informó cero vulnerabilidades conocidas en el momento de la verificación. |
| Infraestructura | Docker Compose validó la configuración normal y la de observabilidad. Helm validó el chart y generó los manifiestos. |

La medición de carga corresponde a la ruta HTTP del servicio Booking sobre PostgreSQL local, con una agenda de prueba y sin Redis disponible. No mide la red de Telegram, el Ingress ni la mezcla de carga de establecimientos en producción.

El motor de Docker Desktop no inició en el equipo de verificación. Se comprobaron PostgreSQL y Kafka en procesos nativos. La construcción de la imagen, el arranque completo de Compose, el paso por Testcontainers y el despliegue del chart deben validarse en un host con Docker o en CI. La generación y el envío de informes usaron un doble del almacenamiento S3 y de Telegram.

El registro en BotFather, el webhook en un dominio HTTPS, las pruebas con credenciales de Stripe, el análisis pasivo de staging, el escenario de 10.000 usuarios y la medición mensual de disponibilidad requieren el entorno de despliegue. El servicio documenta el proceso de incidentes y los radicados se presentan por el responsable del establecimiento.
