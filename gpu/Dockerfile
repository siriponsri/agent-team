FROM nvidia/cuda:12.9.1-devel-ubuntu24.04@sha256:e542739fcaa4f45da5add8c4cf5769783a61628b2518304a5bbe4ace468b8c8f
LABEL org.opencontainers.image.revision="1e9833634c24256df310081363d95835989b54fe"
WORKDIR /src
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends git ca-certificates build-essential cmake libssl-dev && dpkg-query -W >/build-packages.tsv && rm -rf /var/lib/apt/lists/*
RUN git init && git remote add origin https://github.com/ggml-org/llama.cpp && git fetch --depth 1 origin 1e9833634c24256df310081363d95835989b54fe && git checkout --detach FETCH_HEAD && test "$(git rev-parse HEAD)" = "1e9833634c24256df310081363d95835989b54fe"
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=70 -DGGML_NATIVE=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_SERVER=ON -DLLAMA_BUILD_UI=OFF && cmake --build build --target llama-server --parallel 4 && cuobjdump --list-elf build/bin/libggml-cuda.so | grep sm_70
USER 65532:65532
ENTRYPOINT ["/src/build/bin/llama-server"]
