#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "${ROOT_DIR}/tools/ops/backup-path-guard.sh"

ENV_FILE="${EASYSUBWAY_ENV_FILE:-${ROOT_DIR}/.env}"
COMPOSE_FILE="${EASYSUBWAY_COMPOSE_FILE:-${ROOT_DIR}/infra/docker-compose.yml}"
BACKUP_DIR="${1:-${EASYSUBWAY_DATA_SOURCE_ARCHIVE_DIR:-${ROOT_DIR}/.evidence/backups/data-sources}}"
STORAGE_DIR="${EASYSUBWAY_DATA_SOURCE_STORAGE_DIR:-}"

ENV_FILE="$(easysubway_resolve_safe_file "${ENV_FILE}" "required environment file")"
COMPOSE_FILE="$(easysubway_resolve_safe_file "${COMPOSE_FILE}" "compose file")"
STORAGE_DIR="$(easysubway_resolve_safe_dir "${STORAGE_DIR}" "data source storage directory")"
export EASYSUBWAY_DATA_SOURCE_STORAGE_DIR="${STORAGE_DIR}"

umask 077
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"

BACKUP_DIR="$(easysubway_prepare_safe_dir "${BACKUP_DIR}" "backup directory")"

staging_dir="$(mktemp -d "${BACKUP_DIR}/.staging-easysubway-data-sources-${timestamp}.XXXXXX")"
collection_runs_file="${staging_dir}/collection-runs.csv"
raw_archives_file="${staging_dir}/raw-archives.csv"
stream_file="${staging_dir}/archive-stream.txt"
committed=0

cleanup() {
	rm -f "${stream_file}"
	if [[ "${committed}" -eq 0 && -d "${staging_dir}" ]]; then
		rm -rf "${staging_dir}"
	fi
}
trap cleanup EXIT

generate_suffix() {
	LC_ALL=C od -An -tx1 -N4 /dev/urandom | tr -d ' \n'
}

chmod 700 "${staging_dir}"
easysubway_export_compose_parse_env

docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" exec -T postgres sh -lc \
	'psql -v ON_ERROR_STOP=1 -A -t -U "$POSTGRES_USER" "$POSTGRES_DB"' <<'SQL' > "${stream_file}"
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT '__EASYSUBWAY_COLLECTION_RUNS__';
COPY (
SELECT run_id,
	source,
	status,
	requested_by,
	started_at,
	completed_at,
	collected_count,
	failure_message,
	retryable,
	operator_action
FROM data_collection_runs
ORDER BY started_at DESC, run_id ASC
) TO STDOUT WITH (FORMAT csv, HEADER true);
SELECT '__EASYSUBWAY_RAW_ARCHIVES__';
COPY (
SELECT archive_id,
	run_id,
	source,
	source_url,
	storage_uri,
	payload_sha256,
	content_type,
	captured_at
FROM data_source_raw_archives
ORDER BY captured_at DESC, archive_id ASC
) TO STDOUT WITH (FORMAT csv, HEADER true);
COMMIT;
SQL

node "${ROOT_DIR}/tools/ops/data-source-raw-archive-csv.mjs" --split "${stream_file}" "${collection_runs_file}" "${raw_archives_file}"

node "${ROOT_DIR}/tools/ops/data-source-raw-archive-materialize.mjs" "${raw_archives_file}" "${staging_dir}"

rm -f "${stream_file}"
run_suffix="$(generate_suffix)"
final_dir="${BACKUP_DIR}/easysubway-data-sources-${timestamp}.${run_suffix}"
while [[ -e "${final_dir}" ]]; do
	run_suffix="$(generate_suffix)"
	final_dir="${BACKUP_DIR}/easysubway-data-sources-${timestamp}.${run_suffix}"
done
chmod 700 "${staging_dir}"
mv "${staging_dir}" "${final_dir}"
committed=1

trap - EXIT
cleanup
printf 'data source archive written: %s\n' "${final_dir}"
