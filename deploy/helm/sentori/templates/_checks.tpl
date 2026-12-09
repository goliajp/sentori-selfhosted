{{- define "sentori.checks" -}}
{{- if .Values.bootstrap.enabled }}{{ fail "bootstrap requires an image and Job with initialization support" }}{{ end }}
{{- if .Values.upgradeBackup.enabled }}{{ fail "upgradeBackup requires verified backup hook support" }}{{ end }}
{{- $tag := default .Chart.AppVersion .Values.image.tag }}
{{- if and (or (not (regexMatch "^v?[0-9]+[.][0-9]+[.][0-9]+$" $tag)) (semverCompare "<=5.3.1" $tag)) (or .Values.metrics.enabled .Values.ingress.console.enabled .Values.gateway.console.enabled) }}
{{- fail "this server version serves /metrics on the application port; the console catch-all and separate metrics listener require a newer supported version" }}
{{- end }}
{{- end }}

{{- define "sentori.labels" -}}
app.kubernetes.io/name: sentori
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ default .Chart.AppVersion .Values.image.tag | quote }}
app.kubernetes.io/component: server
{{- end }}
