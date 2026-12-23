import { Component, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** What's shown here: something else (the next slide, another song) is drawn afresh after an error. */
  of?: unknown;
  /** Shown in place of what couldn't be drawn; nothing unless given. */
  instead?: (retry: () => void, error: unknown) => ReactNode;
  onError?: (error: unknown) => void;
}

/**
 * Keeps an error in drawing part of a window (something odd in a song) to that part. Without one,
 * React takes away everything in the window: the operator's goes blank, or a screen stays black.
 */
export class Guard extends Component<Props, { failed: { error: unknown } | null; of: unknown }> {
  state = { failed: null as { error: unknown } | null, of: this.props.of };

  static getDerivedStateFromError(error: unknown) {
    return { failed: { error } };
  }

  static getDerivedStateFromProps(props: Props, state: { of: unknown }) {
    return Object.is(props.of, state.of) ? null : { failed: null, of: props.of };
  }

  componentDidCatch(error: unknown) {
    this.props.onError?.(error);
  }

  render() {
    const { failed } = this.state;
    if (!failed) return this.props.children;
    return this.props.instead?.(() => this.setState({ failed: null }), failed.error) ?? null;
  }
}

/** What went wrong, for whoever is asked about it. */
export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
