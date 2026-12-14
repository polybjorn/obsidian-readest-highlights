# The image the forge runner's docker label runs, so a local run and CI see the
# same system. tests/e2e/docker.sh builds and runs it.
FROM node:26-trixie@sha256:dbb2466ce9312874d6fb2e7424c0b85a11ba3da17d1c322d0760c78c47d031ff
COPY apt-packages.txt /tmp/
RUN apt-get update \
  && xargs -a /tmp/apt-packages.txt apt-get install -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/*
