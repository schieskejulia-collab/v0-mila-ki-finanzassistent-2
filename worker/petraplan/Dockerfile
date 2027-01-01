# Derived from PetraPlan's existing invoice worker. Build downloads only publicly
# pinned resources; runtime has no network and handles exactly one document.
FROM node:24-trixie-slim AS verapdf-build
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openjdk-21-jre-headless python3 gnupg \
    && rm -rf /var/lib/apt/lists/*
COPY worker/petraplan/install-verapdf.py /tmp/install-verapdf.py
RUN python3 /tmp/install-verapdf.py

FROM node:24-trixie-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openjdk-21-jre-headless python3 python3-venv tesseract-ocr tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/invoice-python
WORKDIR /opt/petraplan
COPY worker/petraplan/engine-lock.json worker/petraplan/materialize-engine.py ./
RUN python3 materialize-engine.py engine \
    && python3 materialize-engine.py engine --verify-only \
    && /opt/invoice-python/bin/pip install --no-cache-dir --only-binary=:all: -r engine/requirements.txt
# The archived setup verifies the release JAR, ZIP and all 97 configuration files.
RUN /opt/invoice-python/bin/python engine/pruefen.py setup --resources /opt/petraplan/resources \
    && chmod -R a+rX /opt/petraplan/resources
COPY --from=verapdf-build /opt/verapdf/bin/greenfield-apps-1.28.2.jar /opt/verapdf/greenfield-apps-1.28.2.jar
COPY lib/petraplan/petraplan-local-runner.mjs lib/petraplan/petraplan-workspace.mjs lib/
COPY worker/petraplan/isolation.mjs worker/petraplan/entry.mjs worker/petraplan/make-hybrid.py ./
USER 1000:1000
ENTRYPOINT ["node","/opt/petraplan/entry.mjs"]
