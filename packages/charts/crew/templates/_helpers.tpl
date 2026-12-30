{{- define "crew.fullname" -}}
{{- default .Release.Name .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "crew.namespace" -}}
{{- default .Release.Namespace .Values.namespaceOverride }}
{{- end }}

{{- define "crew.partOf" -}}
{{- default (include "crew.fullname" .) .Values.partOfOverride }}
{{- end }}

{{- define "crew.serviceAccountName" -}}
{{- default (default (include "crew.fullname" .) .Values.engine.serviceAccount.name) .Values.serviceAccount.name }}
{{- end }}

{{- define "crew.engineLabels" -}}
app.kubernetes.io/name: {{ include "crew.fullname" . }}
app.kubernetes.io/part-of: {{ include "crew.partOf" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version | replace "+" "_" }}
{{- end }}

{{- define "crew.assistantLabels" -}}
app.kubernetes.io/name: {{ include "crew.fullname" . }}
app.kubernetes.io/part-of: {{ include "crew.partOf" . }}
{{- end }}

{{- define "crew.voiceLabels" -}}
app.kubernetes.io/name: {{ include "crew.fullname" . }}-voice
app.kubernetes.io/part-of: {{ include "crew.partOf" . }}
{{- end }}

{{- define "crew.engineSelectorLabels" -}}
app.kubernetes.io/name: {{ include "crew.fullname" . }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{- define "crew.databaseName" -}}
{{ include "crew.fullname" . }}-db
{{- end }}

{{- define "crew.backupPrefixes" -}}
{{- with .Values.engine.backup.recoverFrom }}
{{- if not $.Values.engine.backup.endpointURL }}
{{- fail "engine.backup.recoverFrom needs engine.backup.endpointURL: the recovery reads the garage ObjectStore" }}
{{- end }}
{{- if eq . (default (include "crew.databaseName" $) $.Values.engine.backup.serverName) }}
{{- fail (printf "engine.backup.recoverFrom %q is the prefix this Cluster archives to: set engine.backup.serverName to a new one" .) }}
{{- end }}
{{- end }}
{{- end }}

{{- define "crew.migrationName" -}}
{{- $inputs := dict "image" .Values.engine.image "sandbox" .Values.engine.sandbox "envFromSecret" .Values.engine.envFromSecret -}}
{{- $digest := toJson $inputs | sha256sum | trunc 20 -}}
{{ include "crew.fullname" . }}-migrate-{{ $digest }}
{{- end }}

{{- define "crew.engineEnv" -}}
- name: KTHX_ENGINE_{{ .name }}
  value: {{ .value | quote }}
{{- end }}
