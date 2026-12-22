FROM eclipse-temurin:17-jdk AS build
WORKDIR /app
COPY gradlew ./
COPY gradle/libs.versions.toml gradle/libs.versions.toml
COPY gradle/wrapper/ gradle/wrapper/
COPY search-core/ search-core/
COPY web/ web/
RUN ./gradlew --no-daemon -p web installDist

FROM eclipse-temurin:17-jre
WORKDIR /app
COPY --from=build /app/web/build/install/torrentsearch-web/ ./
COPY LICENSE ./
ENV HOST=0.0.0.0 PORT=8080
EXPOSE 8080
USER 10001:10001
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bash -ec 'exec 3<>/dev/tcp/127.0.0.1/8080; printf "GET /api/health HTTP/1.0\r\nHost: localhost\r\n\r\n" >&3; read -r status <&3; [[ "$status" == *" 200 "* ]]'
ENTRYPOINT ["/app/bin/torrentsearch-web"]
