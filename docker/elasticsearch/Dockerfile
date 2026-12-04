FROM docker.elastic.co/elasticsearch/elasticsearch-wolfi:8.19.26@sha256:1c58031eac1f9482d670fb0766c166f723eca098f1394477e63d2b9428ad6ace

# Each download source is checked against the same pinned release digest.
RUN <<'SH'
set -eu
fetch_jar() {
    path=$1
    digest=$2
    destination=$3
    for repository in https://maven-central.storage-download.googleapis.com/maven2 https://repo.maven.apache.org/maven2; do
        if curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
                --retry 2 --max-time 60 --output "$destination" "$repository/$path" \
            && printf '%s  %s\n' "$digest" "$destination" | sha256sum -c -; then
            return 0
        fi
    done
    return 1
}
sanitizer=com/googlecode/owasp-java-html-sanitizer
fetch_jar com/google/guava/guava/33.7.2-jre/guava-33.7.2-jre.jar b530942257fb935f8b2cfaa5f8eb5bd59c555fd8e8d01b8ce98912e077ea606c /tmp/guava.jar
fetch_jar com/google/guava/failureaccess/1.0.3/failureaccess-1.0.3.jar cbfc3906b19b8f55dd7cfd6dfe0aa4532e834250d7f080bd8d211a3e246b59cb /tmp/failureaccess.jar
fetch_jar $sanitizer/owasp-java-html-sanitizer/20260101.1/owasp-java-html-sanitizer-20260101.1.jar f313f1d6ae849a18f5122dbef8126dc379ec86cef2dcf8192b478170c7eaf155 /tmp/owasp-java-html-sanitizer.jar
fetch_jar $sanitizer/java8-shim/20260101.1/java8-shim-20260101.1.jar b5d5b10afd2ab1899bd9a859d1d7b59b49e438dab18a7c95d85ac71c1329932a /tmp/java8-shim.jar
fetch_jar $sanitizer/java10-shim/20260101.1/java10-shim-20260101.1.jar 9c20befbc7003af4dee3970fd1f9d01f252d2be9835235509038419fcb68da1d /tmp/java10-shim.jar
SH

USER root
WORKDIR /usr/share/elasticsearch
# Take the distribution's fixes for the base packages. The image pins its OpenSSL 4 packages by
# version, so a plain upgrade leaves them at the release that was built in.
RUN apk upgrade --no-cache \
    && apk add --no-cache --upgrade openssl-4.0-libcrypto openssl-4.0-libssl

# Each module has its own classloader. Preserve the bundled JAR paths when upgrading.
# The HTML sanitizer release loads its two Java shims by name, so they are added beside it.
RUN test "$(find modules -name 'guava-*.jar' | wc -l)" -eq 5 \
    && test "$(find modules -name 'failureaccess-*.jar' | wc -l)" -eq 4 \
    && for module in repository-gcs x-pack-identity-provider x-pack-inference x-pack-security x-pack-watcher; do \
         path="modules/${module}/guava-32.0.1-jre.jar"; \
         test -f "$path" && install -m 0644 -o 1000 -g 0 /tmp/guava.jar "$path" || exit 1; \
         if [ "$module" = x-pack-inference ]; then \
           path="modules/${module}/failureaccess-1.0.3.jar"; \
         else \
           path="modules/${module}/failureaccess-1.0.1.jar"; \
           test -f "$path" || exit 1; \
         fi; \
         install -m 0644 -o 1000 -g 0 /tmp/failureaccess.jar "$path" || exit 1; \
       done \
    && test "$(find modules -name 'owasp-java-html-sanitizer-*.jar' | wc -l)" -eq 1 \
    && test -f modules/x-pack-watcher/owasp-java-html-sanitizer-20211018.2.jar \
    && test -z "$(find modules -name 'java8-shim-*.jar' -o -name 'java10-shim-*.jar')" \
    && install -m 0644 -o 1000 -g 0 /tmp/owasp-java-html-sanitizer.jar modules/x-pack-watcher/owasp-java-html-sanitizer-20211018.2.jar \
    && install -m 0644 -o 1000 -g 0 /tmp/java8-shim.jar modules/x-pack-watcher/java8-shim-20260101.1.jar \
    && install -m 0644 -o 1000 -g 0 /tmp/java10-shim.jar modules/x-pack-watcher/java10-shim-20260101.1.jar \
    && rm /tmp/guava.jar /tmp/failureaccess.jar /tmp/owasp-java-html-sanitizer.jar /tmp/java8-shim.jar /tmp/java10-shim.jar

USER 1000:0
