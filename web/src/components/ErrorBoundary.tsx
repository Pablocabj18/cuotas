import { Component, type ReactNode } from "react";
import { Button } from "./ui";

/** Si una pantalla falla, se muestra un aviso con salida en lugar de una página en blanco. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error(error); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="mx-auto mt-16 max-w-md text-center">
        <h1 className="font-display text-2xl font-semibold">Esta pantalla tuvo un problema</h1>
        <p className="mt-2 text-muted">No se perdió ningún dato guardado. Recargá para seguir.</p>
        <Button className="mt-6" variant="primary" onClick={() => location.reload()}>Recargar</Button>
      </div>
    );
  }
}
