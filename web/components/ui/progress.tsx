"use client"

import * as React from "react"
import * as ProgressPrimitive from "@radix-ui/react-progress"

import { cn } from "@/lib/cn"

const Progress = React.forwardRef<
  React.ElementRef<typeof ProgressPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof ProgressPrimitive.Root>
>(({ className, value, max, ...props }, ref) => {
  const limit = typeof max === "number" && Number.isFinite(max) && max > 0 ? max : 100
  const bounded = typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(value, limit))
    : null
  return (
    <ProgressPrimitive.Root
      ref={ref}
      max={limit}
      value={bounded}
      className={cn(
        "relative h-2 w-full overflow-hidden rounded-full bg-primary/20",
        className
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        className="h-full w-full flex-1 bg-primary transition-all data-[state=indeterminate]:animate-pulse"
        style={bounded == null ? undefined : { transform: `translateX(-${100 - 100 * bounded / limit}%)` }}
      />
    </ProgressPrimitive.Root>
  )
})
Progress.displayName = ProgressPrimitive.Root.displayName

export { Progress }
