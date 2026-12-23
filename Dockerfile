# Matro with NVIDIA encoding, for the author's server (compose.yml) and apps/server/compose.nvidia.yml.
# It needs only explicit NVIDIA device mappings and does not modify the host runtime.
# `LABEL cd.image` belongs in every stage: the CD program finds old layers by it.
FROM ubuntu:26.04 AS nvidia-libs
LABEL cd.image=matro
# The libraries must match the driver the host has loaded. Its kernel reports that version in every container, also in a build step.
# Set the exact package version to build for another machine. Without a driver and a version the image encodes in software.
ARG NVIDIA_DRIVER_BRANCH=
ARG NVIDIA_PACKAGE_VERSION=
# From Launchpad, because it keeps every version. Ubuntu's archive drops the loaded one as soon as a newer driver is out.
RUN set -e; mkdir -p /driver/usr/lib/x86_64-linux-gnu; \
    loaded=$(sed -n 's/^NVRM.* \([0-9]\{3,\}\.[0-9.]*\) .*/\1/p' /proc/driver/nvidia/version 2>/dev/null || :); \
    wanted=${NVIDIA_PACKAGE_VERSION:-$loaded}; \
    if [ -z "$wanted" ]; then echo 'No NVIDIA driver on this machine and no NVIDIA_PACKAGE_VERSION: building without NVENC.'; exit 0; fi; \
    branch=${NVIDIA_DRIVER_BRANCH:-${wanted%%.*}-server}; version=$NVIDIA_PACKAGE_VERSION; \
    apt-get update; apt-get install -y --no-install-recommends curl ca-certificates; \
    if [ -z "$version" ]; then \
      api=https://api.launchpad.net/1.0/ubuntu; \
      curl -fsS --retry 5 "$api/+archive/primary?ws.op=getPublishedBinaries&binary_name=libnvidia-encode-$branch&exact_match=true&distro_arch_series=$api/resolute/amd64&ws.size=300" -o /tmp/found; \
      version=$(grep -o "\"binary_package_version\": \"$loaded-[^\"]*" /tmp/found | sed 's/.*"//' | sort -V | tail -1); \
      [ -n "$version" ] || { echo "Ubuntu has no libnvidia-encode-$branch for the loaded driver $loaded. Set NVIDIA_DRIVER_BRANCH or NVIDIA_PACKAGE_VERSION."; exit 1; }; \
    fi; \
    echo "NVIDIA libraries: $branch $version"; \
    for part in compute decode encode; do \
      curl -fsSL --retry 5 "https://launchpad.net/ubuntu/+archive/primary/+files/libnvidia-$part-${branch}_${version}_amd64.deb" -o /tmp/part.deb; \
      dpkg-deb -x /tmp/part.deb /driver; \
    done

FROM node:24-bookworm-slim AS build
LABEL cd.image=matro
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps ./apps
COPY packages ./packages
RUN npm ci --ignore-scripts --workspace @matro/web --include-workspace-root
RUN npm run build:web

FROM node:24-bookworm-slim
LABEL cd.image=matro
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg libx11-6 libxext6 libssl3 ocl-icd-libopencl1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=nvidia-libs /driver/usr/lib/x86_64-linux-gnu/ /opt/nvidia/
RUN ldconfig /opt/nvidia
WORKDIR /app
COPY --from=build /app/package*.json ./
COPY --from=build /app/apps ./apps
COPY --from=build /app/packages ./packages
RUN npm ci --omit=dev --ignore-scripts --workspace @matro/server
ENV NODE_ENV=production PORT=8484 MATRO_DATA=/data MATRO_MEDIA=/media \
    MATRO_FFMPEG=/usr/bin/ffmpeg MATRO_FFPROBE=/usr/bin/ffprobe \
    MATRO_VIDEO_ENCODER=h264_nvenc LD_LIBRARY_PATH=/opt/nvidia
VOLUME ["/data", "/media"]
EXPOSE 8484
USER node
CMD ["node", "packages/core/server/index.js"]
# Last, because it is new in every build. The server tells it at /version.json.
ARG DEPLOY_COMMIT=
ENV DEPLOY_COMMIT=$DEPLOY_COMMIT
