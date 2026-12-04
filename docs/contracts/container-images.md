# Local container image resolution

This Compose environment is restricted to synthetic local development. Its named
volumes must never hold real DICOM objects, reports, patient information, or
production backups.

Every local runtime image is built from a source image pinned by manifest digest.
The same Dockerfile and source digest are used by Compose and the blocking Trivy
matrix. They intentionally exclude credentials.

## Current runtime

The image table below is authoritative for both Compose files and the image
scan. The November 2026 update keeps PostgreSQL on major 16, Redis on major 7
and the Orthanc application at 26.9.0. Their images pick up the distribution's
security fixes. The pinned [MinIO image](https://images.chainguard.dev/directory/image/minio/overview)
includes both the server and `mc` for provisioning and health checks.

[Elasticsearch 8.19.26](https://www.docker.elastic.co/r/elasticsearch/elasticsearch-wolfi:8.19.26)
bundles fixed Netty, Jackson, jsoup and LZ4 libraries. Its five Guava modules
use the checksum-pinned [33.7.2-jre release](https://repo.maven.apache.org/maven2/com/google/guava/guava/33.7.2-jre/)
and its declared `failureaccess` 1.0.3 dependency. The build takes the
distribution's package fixes with `apk upgrade`; the image pins its OpenSSL 4
libraries by version, so it re-adds them with `--upgrade` to move them to the
fixed release as well. Watcher's HTML sanitizer is replaced in place by the
checksum-pinned
[20260101.1 release](https://repo.maven.apache.org/maven2/com/googlecode/owasp-java-html-sanitizer/owasp-java-html-sanitizer/20260101.1/),
which loads its `java8-shim` and `java10-shim` companions by name; both are
installed beside it in `modules/x-pack-watcher/`. The build tries Google's
Maven Central mirror and Maven Central in order, and installs a JAR only when
its SHA-256 matches the pinned value. The smoke test verifies the
module copies, embedded Jackson, Java futures, compression, index readback,
SQL and HTML extraction on the packaged JVM, as well as the sanitizer and shim
hashes, the OpenSSL package versions and Watcher-style sanitizer calls.

The server includes [Pillow 13.0.0](https://pillow.readthedocs.io/en/stable/releasenotes/13.0.0.html)
for the existing Python 3.11 OCR and attachment paths. The Node build emits
JavaScript on the build host. Native production modules and the Node binary
come from the target architecture.

| Service | Runtime image | Source image | Resolved digest | Dockerfile |
| --- | --- | --- | --- | --- |
| PostgreSQL | `miap/postgres:16.16-alpine3.24` | `postgres:16.16-alpine3.24` | `sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d` | `docker/postgres/Dockerfile` |
| Orthanc | `miap/orthanc:26.9.0-os-20261126` | `orthancteam/orthanc` | `sha256:1ca07ad4a70f67f815e55a558e76718d572ed9d0571268a3fbc1516a9155c5ca` | `docker/orthanc/Dockerfile` |
| MinIO | `miap/minio:2026-11-23-hardened` | `cgr.dev/chainguard/minio` | `sha256:33c0bd052ced5ed23feb802e08c43dc241129ceeccec4182be87fdfb7cccfcf7` | `docker/minio/Dockerfile` |
| Redis | `miap/redis:7.4.12-alpine3.22` | `redis:7.4.12-alpine3.22` | `sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe` | `docker/redis/Dockerfile` |
| Elasticsearch | `miap/elasticsearch:8.19.26-hardened` | `docker.elastic.co/elasticsearch/elasticsearch-wolfi:8.19.26` | `sha256:1c58031eac1f9482d670fb0766c166f723eca098f1394477e63d2b9428ad6ace` | `docker/elasticsearch/Dockerfile` |
| Server | `miap/server:wp16-20261126` | `ubuntu:26.04` | `sha256:d66b366dac61b575bee2aef07e9c26e8070096fbe84a3d4d3eb0da069b5d76db` | `deploy/server/Dockerfile` |
| Nginx | `miap/nginx:wp16-20261126` | `nginx:1.31.10-alpine3.24` | `sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae` | `deploy/nginx/Dockerfile` |

WP-16 adds the last two images in `deploy/compose.yml`, preserving the same five
middleware definitions. Server/nginx run as UID 10001/101. Server retains official
Python 3.11 (`sha256:0dd364ba7e10242f07755449e3a3d0e35f9efd987952737b90def6709ab0c5ce`)
and Node 24.14.0 (`sha256:d8e448a56fc63242f70026718378bd4b00f8c82e78d20eefb199224a4d8e33d8`);
nginx uses that Node source only to build static files. D-44 records the fixed
worker dependencies and optional-installer import patch. See the WP-16 evidence
and STATUS for actual verification; this table does not grant deployment approval.

## Previous image selections

`minio/minio` was unavailable from Docker Hub on 2026-09-18 (`denied:
requested access to the resource is denied` / `unauthorized: authentication
required`). The upstream MinIO Docker guide identifies `quay.io/minio/minio` as
the supported public image, so the local-only Compose service uses that upstream
replacement. Its in-image `mc ready local` command replaces the unavailable
HTTP-client probe.

The generic `docker.elastic.co/elasticsearch/elasticsearch:8` tag was also not
published by the Elastic registry. Elastic's 8.x Docker guide specifies
`8.19.21` and its hardened Wolfi variant at the time. That image retained Elasticsearch
8.19.21 and replaced the bundled Netty 4.1.135 artifacts with checksum-pinned
4.1.137 artifacts from Maven Central, the compatible release containing the
Trivy-reported fixes.

On 2026-09-29, the blocking scan identified CVE-2026-68497 (HIGH) in four
bundled Jackson Databind 2.18.9 copies. The hardened image additionally replaces
all four with Maven Central's 2.18.10 patch, which the
[upstream release notes](https://github.com/FasterXML/jackson/wiki/Jackson-Release-2.18.10)
identify as fixed. The downloaded JAR was checked against Maven Central's SHA512
and its SHA256 is pinned in the Dockerfile. Existing JAR paths are preserved for
Elastic's module loading/policies; the embedded implementation and Maven metadata
are 2.18.10. The build fails if the expected four old paths are absent. This is a
dependency patch, not a vulnerability waiver; HIGH/CRITICAL remain blocking.

On 2026-10-02, the resumed blocking scan identified additional fixed HIGH findings:
Redis libcrypto3/libssl3 CVE-2026-75804 and CVE-2026-84782; Orthanc OpenSSL
CVE-2026-84782; Elasticsearch Jackson Core CVE-2026-89407/CVE-2026-89425 and
Databind CVE-2026-91776/CVE-2026-91777. The original source digests remain pinned.
Redis pins both libraries to Alpine 3.3.7-r2; Orthanc pins libssl3t64, openssl and
openssl-provider-legacy to Ubuntu 3.5.5-1ubuntu3.7 (the current repository candidate,
newer than the scanner's unavailable 3.6 minimum fix). Elasticsearch replaces all
nine Core and four Databind copies with 2.18.11, verifies counts, preserves module
paths and pins SHA256 after checking Maven Central SHA512. Three additional Core copies are embedded in the SQL CLI and the two x-content
archives. The build replaces their Core payloads using the bundled JDK, rejects
signed archives and retains Elastic manifests, module descriptors and implementation
paths. The isolated smoke script verifies all 13 standalone hashes, exact embedded
Core payloads, SQL CLI startup, JSON index/search and SQL. The runtime user,
service versions, source digests and HIGH/CRITICAL blocking policy are unchanged.
Existing local containers/data volumes are not automatically replaced by this patch.

On 2026-10-06, the merged WP-12 Security run identified CVE-2026-75140 (HIGH)
in the attachment module's jsoup 1.21.2. The image replaces its sole JAR with
Maven Central's checksum-pinned 1.23.2, retaining the module's original path and
UID/GID. Maven Central SHA512 was verified before pinning SHA256. The
[official release](https://jsoup.org/news/release-1.23.2) includes nested XML
namespace/depth safeguards; the release tag contains upstream fix commit
`862ba2f`. The isolated smoke additionally checks the jsoup payload hash/version
and HTML attachment extraction. Existing source digests, runtime user and scan
thresholds remain unchanged. Running local services/volumes are not replaced.

Local verification (2026-10-06, macOS arm64 Docker Desktop): final amd64 image
built; `aquasec/trivy:0.70.0 image --input ... --scanners vuln --severity
HIGH,CRITICAL --exit-code 1` with freshly updated vulnerability/Java databases
returned exit 0 and zero HIGH/CRITICAL findings. Like the failed merge run, Trivy
reported 133 OS packages skipped for mismatched PURL namespace (69 recognized
Chainguard packages plus JAR scanning); this result is limited to that scanner
coverage. The same Dockerfile's arm64 build
passed `python3 scripts/verify-elasticsearch-image.py
miap/elasticsearch:jsoup-1.23.2-arm64-smoke linux/arm64`: non-root startup,
Jackson/jsoup hashes and metadata, embedded Core payloads, JSON indexing/search,
SQL and synthetic HTML attachment extraction. amd64 runtime smoke on this arm64
host failed before module loading: `seccomp unavailable: CONFIG_SECCOMP not
compiled into kernel`; this is retained as an environment limitation, not a
runtime pass. The ES Security matrix now runs this isolated smoke on native amd64 after its
blocking scan; that result is pending remote validation.
Existing 45 script tests, forbidden-file check and `docker compose ... config
--quiet` passed. Raw local output is ignored under `reports/es-jsoup-20261006/`;
no application behavior or persistent service data changed. Rollback uses the
previous Git image definition but reintroduces the blocked finding, so requires
security disposition before use.

On 2026-09-19, Redis moved from `redis:7` to the exact Redis 7 Alpine release
below. Local image inspection confirmed the manifest digest, and the existing
synthetic `miap-redis-data` volume was reused without deletion. Redis 7.4.11
reached healthy and aggregate readiness returned HTTP 200. The blocking matrix
now builds and scans the same digest-pinned local runtime image used by Compose.

PostgreSQL replaces the vulnerable Go-based `gosu` helper with Alpine's native
`su-exec` while retaining the upstream entrypoint's volume ownership repair.
Orthanc removes the runtime-unneeded `linux-libc-dev` headers. The archived
upstream MinIO container is replaced by Chainguard's current MinIO build of the
same product (`RELEASE.2026-07-17T12-07-51Z`, Go 1.27.1) under its default
non-root UID/GID `65532:65532`. Existing synthetic MinIO volumes require a
one-time ownership migration from the previous root-running image. Redis keeps
the exact previously selected 7.4.11 Alpine source image.
All five final images explicitly declare a non-root runtime user; PostgreSQL,
Orthanc, MinIO, Redis, and Elasticsearch run as UID 70, 999, 65532, 999, and
1000 respectively in the local Compose environment.

On 2026-10-10, PRs #60/#61/#62 were blocked by the same four HIGH findings.
Elasticsearch's sole `lz4-java` 1.11.1 payload is replaced with Maven Central's
1.11.4 ([artifact](https://repo.maven.apache.org/maven2/at/yawk/lz4/lz4-java/1.11.4/)),
fixing CVE-2026-106451. SHA512 was checked before pinning SHA256; the existing
JAR path, module name and UID/GID are retained. The isolated runtime smoke checks
its hash/metadata, LZ4 compression/decompression with the selected implementation
and safe Java fallback, and flushed ES source readback alongside existing search,
SQL and attachment tests.

The server's three Go findings (CVE-2026-78667, CVE-2026-78669 and
CVE-2026-97031) belong to Ubuntu's `/usr/bin/pebble`. Image inspection confirmed
that this binary has no dpkg package owner. It is removed from the final image:
the application starts Node directly, Compose supplies `init: true`, and no
application, worker or deployment script invokes Pebble. No package database is
altered, and required Node/Python/document conversion tools remain present.
The updated image tags are used consistently by Compose, scans and worker
verification. Source digests, non-root users and HIGH/CRITICAL gates are unchanged;
no ignore rules are added. Existing containers and data volumes are not replaced.
Reverting these image changes reintroduces the blocked findings.

Local verification for this patch (2026-10-10): both final `linux/amd64` images
built successfully and Trivy 0.70.0 with freshly downloaded vulnerability/Java
DBs returned exit 0, zero HIGH/CRITICAL. The ES scan retains its existing
133-package PURL namespace coverage warning; this is not a claim of complete OS
coverage. The same ES Dockerfile's native arm64 smoke passed the checks above;
CI runs that smoke on native amd64. The server's isolated non-root smoke verified
Pebble absence, Node 24.14.0, Python 3.11.17, Poppler and LibreOffice. All 45
script tests, forbidden-file check and both Compose config checks passed; the
read-only reviewer found no blocking issue. Raw local evidence is ignored under
`reports/security-20261010/`. Remote results are the checks on each PR's current
head; no local scan grants release approval.

On 2026-10-12, PR #62's refreshed scan reported CVE-2026-78669 (HIGH) in
the existing MinIO image's `mc` and `minio` Wolfi packages. The image now pins
Chainguard's multi-architecture manifest
`sha256:dc455cdd4db6e390b1b26514f15ff37681a777bf8dab41aac445a0259f751e56`.
The inspected amd64 packages are `mc 0.20250813.083541-r26` and
`minio 0.20260922.192518-r2`, both built with Go 1.27.2. Compose and the
blocking matrix use the same `miap/minio:2026-09-22-hardened` image. UID/GID
65532, the `mc ready local` probe, bucket policies and scan thresholds remain
unchanged; `mc` is retained for health checks and deployment provisioning.

Local verification (macOS arm64 Docker Desktop, final image linux/amd64):
Trivy 0.70.0 with a freshly downloaded DB returned zero HIGH/CRITICAL across
23 recognized Wolfi packages. An isolated synthetic volume verified old-image
write/new-image read, `mc` bucket/account/policy provisioning, and the locked
AWS SDK 3.1147.0 Head/Put/Get/Delete operations with byte, content-type and
metadata checks, plus readback after a container restart. Anonymous reads,
wrong-key reads, runtime bucket creation and access outside the allowed
buckets returned 403. Local diagnostics
are retained under ignored `reports/minio-security-20261012/`; remote evidence
is the current PR checks. Existing services and volumes are not replaced.
Reverting the image reintroduces the finding; this forward-upgrade test does
not establish that data written by the new version supports downgrade.

On 2026-12-04, the Security run for #71 reported nine fixed HIGH findings in
the pinned Elasticsearch base image: CVE-2026-107494 and CVE-2026-124709 in
`openssl-3.5-libcrypto`, `openssl-3.5-libssl`, `openssl-4.0-libcrypto` and
`openssl-4.0-libssl`, and CVE-2025-66021 in Watcher's
`owasp-java-html-sanitizer` 20211018.2. The hardened image now runs
`apk upgrade` and re-adds the version-pinned OpenSSL 4 libraries with
`--upgrade`; `/etc/apk/world` keeps their names without the old pins. The
sanitizer JAR is replaced in place with 20260101.1, keeping its bundled path.
That release fails with `NoClassDefFoundError: org/owasp/shim/Java8Shim`
unless its two shims are on the module classpath, so the build installs them
next to the sanitizer and stops if the old JAR path is missing or shim JARs
already exist. Maven Central's published SHA-256 and SHA-512 were checked
before pinning SHA-256, and Google's mirror served identical bytes. No scan
threshold or ignore rule changed; the source digest and runtime user are
unchanged.

The Security run on the first revision of this fix then reported the same two
OpenSSL findings in the hardened MinIO image's `openssl-4.0-libcrypto`
4.0.3-r8. That image ships no package manager, so the MinIO source digest now
points to Chainguard's rebuilt image. Its `minio` 0.20261123.001037-r1 and
`mc` 0.20250813.083541-r29 packages keep their versions,
`openssl-4.0-libcrypto` is 4.0.4-r0, and the 23-package set is identical on
amd64 and arm64. The hardened image tag is unchanged, so a local copy of that
tag has to be rebuilt before it picks up the change.

Local verification (2026-12-04, macOS arm64 Docker Desktop): the arm64 image
built and `python3 scripts/verify-elasticsearch-image.py … linux/arm64`
passed. A control image built from the same Dockerfile without the two shims
failed to start with the `NoClassDefFoundError` above under both the CI smoke
settings and a configured email account, so the existing readiness check
covers the module classpath. With the shims, a manually executed watch with an
HTML email body reached the SMTP connection step and failed only on the
unavailable server. The MinIO candidate ran the same isolated smoke as the
previous image on a disposable volume: the `mc ready local` probe, bucket
creation, authenticated and anonymous object upload/download, anonymous write
denial under the download policy and anonymous read denial under the private
policy, a sub-account with an attached policy, and readback after a container
restart. Both images produced the same results. The local Trivy scan did not
complete because the vulnerability database download failed; the remote
checks on the PR are the scan evidence. Existing running containers and data
volumes are not replaced. Reverting the change reintroduces the blocked
findings.
