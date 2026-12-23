set -eu
umask 077
export PGPASSWORD="$(cat /run/secrets/backup)"
while true; do
  name="kpaso-$(date -u +%Y%m%dT%H%M%SZ).dump"
  pg_dump --format=custom --schema=public --no-owner --file="/backups/$name.partial" \
    --exclude-table-data-and-children=public.events \
    --exclude-table-data-and-children=public.event_votes \
    --exclude-table-data-and-children=public.event_reports \
    --exclude-table-data-and-children=public.event_moderation_audit \
    --exclude-table-data-and-children=public.event_moderation_analysis \
    --exclude-table-data-and-children=public.event_severity_audit \
    --exclude-table-data-and-children=public.publication_requests \
    --exclude-table-data-and-children=public.admin_sessions \
    --exclude-table-data-and-children=public.admin_login_transactions \
    --exclude-table-data-and-children=public.admin_email_challenges \
    --exclude-table-data-and-children=public.admin_refresh_tokens
  pg_restore --list "/backups/$name.partial" >/dev/null
  mv "/backups/$name.partial" "/backups/$name"
  cd /backups
  sha256sum "$name" >"$name.sha256"
  printf 'Backup completed: %s\n' "$name"
  sleep 21600
done
