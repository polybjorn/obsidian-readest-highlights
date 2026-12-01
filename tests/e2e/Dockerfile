# The image the forge runner's docker label runs, so a local run and CI see the
# same system. tests/e2e/docker.sh builds and runs it.
FROM node:26-trixie@sha256:6d0ae40489ede3f88e546051a5cfb39e4f84390909f8966590da1956b37ad65c
COPY apt-packages.txt /tmp/
RUN apt-get update \
  && xargs -a /tmp/apt-packages.txt apt-get install -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/*
