# Sentori on Kubernetes

Install one Sentori replica with an external PostgreSQL 18 database and a ReadWriteOnce PVC. A restart interrupts service. Keep the Helm release name, database, volume and master key across upgrades.

Create a runtime Secret outside Helm containing SENTORI_DATABASE_URL, SENTORI_OWNER_EMAIL, SENTORI_OWNER_PASSWORD, SENTORI_BASE_URL and SENTORI_MASTER_KEY. Store the master key separately from backups. Use env for ordinary settings such as retention days. Set secrets.existingSecret to the Secret name.

To send password links by email, set smtp.host, smtp.port, smtp.from and, if the server requires authentication, smtp.user; put SENTORI_SMTP_PASS in the runtime Secret. smtp.tls is starttls (default) or plain. Without smtp.host, password links are not emailed: the owner issues them from Settings → Users and hands them over.

To give a vendor's support staff an account, set supportAccount.email. On first start the server creates the account without a password and emails a setup link that is valid for 24 hours; the owner can send a new one from Settings → Users. The account sees every project and the instance settings but cannot manage accounts. The owner can disable it; restarts keep it disabled. Changing the address moves the account to the new address and requires a new setup link. The address must not belong to another account.

    helm upgrade --install sentori ./deploy/helm/sentori --namespace telemetry --set secrets.existingSecret=sentori-runtime --wait --timeout 20m

The image defaults to Chart.appVersion. Set image.repository and image.digest to pin a registry manifest, image.tag to document its version, and imagePullSecrets for a private registry. A digest takes precedence when pulling. The pilot preset is for evaluation; its 10Gi PVC is an initial allocation, not a capacity rating. Supply measured resources for your workload. The other presets require load-test results.

Use ingress.public for SDK traffic or gateway.public with the Gateway API installed. The event path prefix includes attachment upload and the deliberately unauthenticated, IP-rate-limited event-format validator. The batch endpoint uses an exact match. Gateway public routes allow POST. The console hostname routes the entire application; restrict access at the controller. Version 5.3.1 serves metrics on its application listener, so this chart rejects console catch-all and separate metrics settings for that version. Keep metrics private and enable ServiceMonitor only with its CRD installed.

When networkPolicy.enabled is true, provide ingressControllerNamespace and egress.databaseTo; set monitoringNamespace for access to enabled metrics. Supply SMTP and integration destinations as needed. Network policy enforcement requires a capable CNI. The service runs non-root with a read-only root filesystem, writable /tmp and persisted /data. This development candidate still runs migrations at startup. Bootstrap and upgrade backup hooks are pending; enabling them fails during rendering.

## Migrating RC1 values

| RC1 | Current key |
|---|---|
| image string | image.repository, image.tag and optional image.digest |
| existingSecret | secrets.existingSecret |
| startupFailureThreshold | startupProbe.failureThreshold |
| ingresses / httpRoutes lists | ingress.public / ingress.console and gateway.public / gateway.console |
| networkPolicy.ingress / egress arrays | ingressControllerNamespace, monitoringNamespace and structured egress destinations |
| metrics.serviceMonitor boolean | metrics.serviceMonitor.enabled and interval |
