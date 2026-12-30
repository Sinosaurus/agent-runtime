# 离线预构建 Keycloak 镜像（linux/amd64）
# 构建阶段完成 Quarkus 预编译，内网离线环境启动仅需数秒且零外网依赖
FROM quay.io/keycloak/keycloak:26.8.3 AS builder

ENV KC_DB=postgres
ENV KC_HEALTH_ENABLED=true
ENV KC_METRICS_ENABLED=true
ENV KC_HTTP_RELATIVE_PATH=/sso

RUN /opt/keycloak/bin/kc.sh build

FROM quay.io/keycloak/keycloak:26.8.3
COPY --from=builder /opt/keycloak/ /opt/keycloak/
EXPOSE 8080 9000
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized"]
