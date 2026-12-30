# Air-gapped offline wrapper for maximhq/bifrost (linux/amd64)
# Bakes pricing.json & model-parameters.json into /opt/bifrost so Bifrost boots
# with zero external internet access in air-gapped intranet K8s clusters.

FROM alpine:3.21 AS fetcher
RUN apk add --no-cache curl \
    && mkdir -p /opt/bifrost \
    && curl -fsSL -o /opt/bifrost/pricing.json https://getbifrost.ai/datasheet \
    && curl -fsSL -o /opt/bifrost/model-parameters.json https://getbifrost.ai/datasheet/model-parameters

FROM maximhq/bifrost:latest
USER root
COPY --from=fetcher /opt/bifrost/pricing.json /opt/bifrost/pricing.json
COPY --from=fetcher /opt/bifrost/model-parameters.json /opt/bifrost/model-parameters.json
COPY bifrost-config.json /opt/bifrost/default-config.json
COPY offline-entrypoint.sh /app/offline-entrypoint.sh
RUN chmod +x /app/offline-entrypoint.sh && chmod -R a+rX /opt/bifrost

ENTRYPOINT ["/app/offline-entrypoint.sh"]
CMD ["/app/main"]
