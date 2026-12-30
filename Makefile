.PHONY: build web server dev test docker clean

build: web server

web:
	cd web && npm ci && npm run build

VERSION ?= $(shell git describe --tags --always 2>/dev/null || echo dev)
COMMIT ?= $(shell git rev-parse --short HEAD 2>/dev/null)
LDFLAGS = -s -w -X main.version=$(VERSION) -X main.commit=$(COMMIT) -X main.buildDate=$(shell date -u +%Y-%m-%dT%H:%M:%SZ)

server:
	CGO_ENABLED=0 go build -trimpath -ldflags="$(LDFLAGS)" -o bin/tabernacle .

# Run the API on :8080 and Vite (with /api proxied) on :5173.
dev:
	@trap 'kill 0' EXIT; go run . & (cd web && npm run dev)

test:
	go vet ./... && go test ./...
	cd web && npm test && npm run check

docker:
	docker build --build-arg VERSION=$(VERSION) --build-arg COMMIT=$(COMMIT) -t tabernacle .

clean:
	rm -rf bin web/dist
