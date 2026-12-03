# Arquitectura e integración

Cada dominio de la aplicación tiene un proceso HTTP independiente y su propio Service de Kubernetes. Comparten las migraciones de PostgreSQL, el contrato REST y las funciones de autenticación. La variable DOMAIN selecciona el punto de montaje del proceso. El gateway vuelve a comprobar el JWT antes de reenviar la solicitud. El servicio comprueba el usuario activo, versión de sesión, consentimiento, rol y negocio dentro de la transacción.

```mermaid
flowchart LR
  T[Telegram] --> B[Webhook del bot]
  B --> G[API Gateway]
  M[Mini App en Telegram] --> G
  G --> I[Auth y Tenant]
  G --> C[Catalog]
  G --> R[Booking]
  G --> P[Payment]
  G --> F[Reporting y Audit]
  R --> DB[(PostgreSQL con RLS)]
  R --> Cache[(Redis)]
  DB --> O[Publicador de outbox]
  O --> K[(Kafka)]
  K --> N[Notification]
  N --> T
  R -->|gRPC| N
  P --> S[Stripe Checkout]
  S -->|Webhook firmado| G
  F --> A[(S3 privado)]
```

## Reserva y capacidad

Los comandos bloquean por negocio mediante un advisory lock transaccional. El aislamiento READ COMMITTED deja que el segundo comando vea la reserva confirmada por el primero después de tomar el bloqueo. La selección de fecha usa Bogotá. La agenda se divide en inicios cada 15 minutos desde la apertura y admite duraciones de cualquier número entero de minutos. El algoritmo comprueba los límites del turno, los cambios de capacidad y cada inicio y fin de una cita. Los intervalos son semiabiertos. Una cita puede empezar exactamente cuando acaba otra. Una excepción con cero operarios o puestos cierra el intervalo. Una placa tiene como máximo una cita simultánea en el establecimiento.

Cada cambio de reserva incorpora una versión a booking_event y actualiza la proyección booking y el outbox en la misma transacción. La consulta de disponibilidad usa una caché Redis de 30 segundos con revisión por negocio. La escritura consulta directamente la base. El historial de eventos conserva las condiciones de la cita, y la tabla de reservas mantiene la placa para poder suprimirla. El script scripts/rebuild-projection.sql reaplica la última versión a filas existentes durante mantenimiento.

## Pagos y avisos

Stripe Checkout aloja el formulario. El backend valida firma, referencia, importe y moneda. El evento repetido conserva el estado confirmado. Un trabajo reconcilia pagos abiertos y solicita devoluciones de reservas pagadas y canceladas. En una cita impaga queda registrada la penalización pendiente. No se debita una tarjeta sin autorización. Se bloquean temporalmente nuevas llamadas a la pasarela después de tres fallos.

Kafka transporta eventos de reserva, pago e informe. Se confirma la publicación después de la respuesta del broker. Los consumidores usan claves únicas para la cola de Telegram. Un recordatorio se invalida al reprogramar o cancelar. El envío externo tiene semántica de al menos una vez. Si Telegram acepta el mensaje y el proceso cae antes de guardar el acuse puede repetirse un aviso. Los mensajes de texto se dividen en fragmentos de 4.000 unidades UTF-16.

## Reportes y datos personales

El PDF informa de reservas, servicios solicitados, cancelaciones y ocupación programada. Esta última divide minutos de citas vigentes por minutos de capacidad configurada durante el periodo. Modificar el horario semanal cambia el denominador de informes históricos que vuelvan a generarse. El almacenamiento debe ser privado. El bot envía el documento y usa un enlace firmado temporal si supera 5 MiB. La suscripción mensual genera el informe del mes anterior según Bogotá.

El consentimiento y su fecha están vinculados al hash SHA-256 del aviso. La Mini App ofrece consulta, corrección, supresión y preferencia comercial. La supresión anonimiza la cuenta y la placa una vez resueltas las reservas activas. Para eliminar una cuenta de dueño debe quedar otro dueño. El proceso de auditoría purga registros de más de un año. El operador debe alinear las copias de seguridad y la rotación de llaves con la misma política.

## Puesta en producción

TLS termina en el Ingress. Para los enlaces internos configura mTLS con la malla del clúster, TLS en PostgreSQL y Redis y cifrado de volúmenes, secretos de Kubernetes, copias y objetos. gRPC acepta GRPC_CA_FILE, GRPC_CERT_FILE y GRPC_KEY_FILE. El entorno Compose local usa una red privada de desarrollo. Los enlaces de descarga expiran en diez minutos y pasan por el gateway, que delega a Reporting la comprobación de la autorización vigente. El proceso horario elimina los objetos con más de un día. Compose usa SeaweedFS como almacenamiento compatible con S3.

Un dueño o administrador registra un incidente en la Mini App. La aplicación conserva el incidente, avisa a los responsables y permite guardar el radicado. La presentación ante la SIC corresponde al responsable del establecimiento. El despliegue necesita la identidad y contacto reales del responsable, política de tratamiento publicada, revisión del aviso y un procedimiento humano de atención de derechos e incidentes. La documentación técnica por sí sola no certifica el cumplimiento legal.
