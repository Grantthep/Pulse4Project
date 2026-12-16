FROM postgres:16
RUN apt-get update -q && apt-get install -y -q --no-install-recommends postgresql-16-pgtap libtap-parser-sourcehandler-pgtap-perl \
  && rm -rf /var/lib/apt/lists/*
