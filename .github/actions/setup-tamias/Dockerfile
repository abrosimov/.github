FROM ghcr.io/abrosimov/tamias:v0.4.0@sha256:e14a80ebaf90b1458d196fbe39ee75b61a5202864be97ee99ccd72e06cac1d4d AS release

FROM scratch
COPY --from=release /tamias /tamias
