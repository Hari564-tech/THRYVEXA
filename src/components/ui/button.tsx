import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 font-medium disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/40 transition-transform duration-150 ease-out active:not-disabled:scale-[0.96]",
  {
    variants: {
      variant: {
        ghost: "bg-transparent text-mist hover:bg-raised hover:text-ink",
        subtle: "bg-raised text-ink hover:bg-hover",
        primary: "bg-accent text-accent-fg",
        danger: "bg-danger/15 text-danger hover:bg-danger/25",
      },
      size: {
        sm: "h-8 rounded-md px-2.5 text-xs",
        md: "h-10 rounded-lg px-3.5 text-sm",
        icon: "size-10 rounded-lg",
        iconSm: "size-8 rounded-md",
      },
    },
    defaultVariants: { variant: "ghost", size: "md" },
  },
);

export function Button({
  className,
  variant,
  size,
  asChild,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "button";
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
