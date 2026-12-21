# The image the forge runner's docker label runs, so a local run and CI see the
# same system. tests/e2e/docker.sh builds and runs it.
FROM node:26-trixie@sha256:92161bd46fb90ae229ff170d73c37f231bb152f52d2264b72b8ac5d00c760f21
COPY apt-packages.txt /tmp/
RUN apt-get update \
  && xargs -a /tmp/apt-packages.txt apt-get install -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/*
