#!/usr/bin/env bash
# Geolocation from a real database file: the seed writes places straight into ip_locations, so until this stage nothing
# had ever handed finstats' reader an .mmdb. `qa-seed mmdb` writes one of invented places on the documentation ranges
# (London, Oslo named only in Norwegian, Iceland without a city), and finstats is held to what it reads from it.
# Its own finstats and pretend Jellyfin, on 8621-8622.
APP="${QA_GEO_APP_PORT:-8621}"; JF="${QA_GEO_JF_PORT:-8622}"; N_BULK="${N_BULK:-1000}"
# shellcheck source=solo.sh
source "$(dirname "${BASH_SOURCE[0]}")/solo.sh"

"$QA_TOOLS/qa-seed" mmdb "$T/QA-City.mmdb" city && "$QA_TOOLS/qa-seed" mmdb "$T/QA-Country.mmdb" country || { echo "  ✗ the databases could not be written"; exit 1; }
D="$T/geo"; fresh "$D"
now=$(date +%s)
play() { echo "('live', '$ALEX', 'alex', '1:qageo$1', 'Big Buck Bunny', 'Movie', $((now - 7200 - $1 * 60)), $((now - 3600 - $1 * 60)), 3600, '$2', $3, 0)"; }
q "$D" "DELETE FROM ip_locations; DELETE FROM home_addresses;
  INSERT INTO playbacks(source, user_id, user_name, item_id, item_name, item_type, started_at, ended_at, duration_s, remote_ip, is_local, active) VALUES
  $(play 1 203.0.113.98 0), $(play 2 198.51.100.7 0), $(play 3 192.0.2.200 0), $(play 4 203.0.113.200 0), $(play 5 192.168.1.23 1);" || exit 1
place() { q "$D" "SELECT ifnull(city, '-') || '|' || ifnull(region, '-') || '|' || ifnull(country, '-') || '|' || ifnull(country_code, '-') || '|' || ifnull(round(latitude, 2), '-') || '|' || ifnull(timezone, '-') FROM ip_locations WHERE ip = '$1'"; }

section "A city database dropped into the data folder"
mkdir -p "$D/geoip"; cp "$T/QA-City.mmdb" "$D/geoip/QA-City.mmdb"
boot "$D" || { bad "finstats did not start" "$(tail -5 "$D/finstats.log")"; exit 1; }
grep -q "geolocation database: .*QA-City.mmdb (QA-City, built 2026-01-01)" "$D/finstats.log" && ok "it is found and named, with the day it was built" \
  || bad "it is found and named" "$(grep -i geolocation "$D/finstats.log" | head -3)"
for _ in $(seq 1 100); do [ "$(q "$D" 'SELECT COUNT(*) FROM ip_locations')" -ge 4 ] && break; sleep 0.1; done
got=$(place 203.0.113.98); [ "$got" = "London|England|United Kingdom|GB|51.51|Europe/London" ] && ok "an address it knows is placed in every field ($got)" || bad "an address it knows is placed in every field" "$got"
got=$(place 198.51.100.7); [ "$got" = "Oslo|-|Norway|NO|59.91|Europe/Oslo" ] && ok "a city named only in another language keeps that name, and a country code is upper case ($got)" || bad "a city named only in another language" "$got"
got=$(place 192.0.2.200); [ "$got" = "-|-|Iceland|IS|-|-" ] && ok "a country without a city is a place too ($got)" || bad "a country without a city is a place too" "$got"
got=$(place 203.0.113.200); [ "$got" = "-|-|-|-|-|-" ] && ok "an address it does not know is looked up once and has no place" || bad "an address it does not know" "${got:-no row at all}"
got=$(place 192.168.1.23); [ -z "$got" ] || [ "$got" = "-|-|-|-|-|-" ] && ok "an address on the home network is given no place of its own" || bad "an address on the home network is given no place of its own" "$got"
sec=$(api "$BASE/api/security?days=0")
kind=$(printf %s "$sec" | "$QA_TOOLS/qa-check" json database.kind); [ "$kind" = "QA-City" ] && ok "the Security page names the database" || bad "the Security page names the database" "$kind"
for label in "London, United Kingdom" "Oslo, Norway"; do
  printf %s "$sec" | grep -q "\"label\":\"$label\"" && ok "the map has $label" || bad "the map has $label" "$(printf %s "$sec" | head -c 300)"
done
# A country without coordinates cannot be drawn on the map, but it is a country: counted among them, and not unplaced.
printf %s "$sec" | grep -q '"code":"IS","name":"Iceland","plays":1' && ok "a country known without coordinates is counted among the countries" \
  || bad "a country known without coordinates is counted among the countries" "$(printf %s "$sec" | grep -o '"countries":\[[^]]*\]')"
missing=$(printf %s "$sec" | "$QA_TOOLS/qa-check" json addresses_without_place)
nowhere=$(q "$D" "SELECT COUNT(DISTINCT p.remote_ip) FROM playbacks p JOIN ip_locations l ON l.ip = p.remote_ip WHERE COALESCE(p.is_local, 0) = 0 AND l.latitude IS NULL AND l.country_code IS NULL")
[ "$missing" = "$nowhere" ] && [ "$nowhere" -ge 1 ] && ok "only the addresses it could not place at all count as without a place ($missing)" || bad "only the addresses it could not place at all count as without a place" "$missing, where $nowhere have neither a country nor coordinates"

section "A database that cannot place anybody"
stop
rm -f "$D/geoip/QA-City.mmdb"; cp "$T/QA-Country.mmdb" "$D/geoip/QA-Country.mmdb"
boot "$D" || { bad "finstats did not start with a country database" "$(tail -5 "$D/finstats.log")"; exit 1; }
grep -q 'is a `QA-Country` database; FinStats needs a city database' "$D/finstats.log" && ok "a country database is refused, and says why" \
  || bad "a country database is refused, and says why" "$(grep -i geolocation "$D/finstats.log" | tail -2)"
[ "$(api "$BASE/api/security?days=0" | "$QA_TOOLS/qa-check" json database)" = "None" ] && ok "and the Security page says there is no database" || bad "and the Security page says there is no database"

section "A database named in FINSTATS_GEOIP_DB"
stop
rm -f "$D/geoip/"*.mmdb
boot "$D" FINSTATS_GEOIP_DB="$T/QA-City.mmdb" || { bad "finstats did not start" "$(tail -5 "$D/finstats.log")"; exit 1; }
file=$(api "$BASE/api/security?days=0" | "$QA_TOOLS/qa-check" json database.file); [ "$file" = "QA-City.mmdb" ] && ok "the file it names is the one used" || bad "the file it names is the one used" "$file"
c=$(code -X POST "$BASE/api/security/database"); [ "$c" = 400 ] && ok "and finstats will not download one over it ($c)" || bad "and finstats will not download one over it" "$c"
# The file is the owner's to replace while finstats runs: copied over in place, it is never read half-written.
head -c 100 /dev/urandom >"$T/QA-City.mmdb"
sleep 0.5; kill -0 "$FIN" 2>/dev/null && ok "overwriting the file in use does not bring finstats down" || bad "overwriting the file in use brought finstats down"
[ -z "$(panics "$D")" ] && ok "nothing panicked" || bad "nothing panicked" "$(panics "$D")"
stop
exit $fail
