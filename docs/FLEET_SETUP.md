# Fleet setup for the owner

Students see a bus only when all of these are true at the same time (this is the same rule the server applies to the
student list, and the administrator overview uses it too):

1. The bus is **enabled and not archived** (status Active).
2. The bus has a **current assignment** (active) to a route.
3. That route is **enabled and not archived** (status Active).
4. The driver on that assignment is **enabled and not archived** (status Active).

A bus that is enabled but has no assignment is not shown, however complete its route is. This is intentional: an
unassigned bus has no known driver or route to show.

The administrator overview shows a **Fleet setup** panel whenever the fleet is incomplete. It reports how many buses
are enabled and not archived, how many have no active assignment, and how many students from the same college can see.

## Steps

Do these in the administrator dashboard, signed in as the administrator. Only do this for buses, routes and drivers
the college has authorised.

1. **Enable the bus.** Open *Fleet (Buses)*. If the bus is disabled, choose Enable on its row. Use only buses the college has authorised.
2. **Configure the route and its stops.** Open *Routes & Stops*. Create the route if it does not exist. Add its stops in
   order. If the route is disabled, choose Enable on the route. Stops are needed for stop progress and ETAs; the student list does not depend on
   them, but students will see little route detail without them.
3. **Enable the driver.** Open *Drivers*. If the driver is disabled, choose Enable on their row. Only authorised drivers may be enabled.
4. **Create an active assignment.** Open *Assignments*. In *Assign a driver*, choose the driver, the bus and the
   route, then choose Assign. The server refuses a disabled bus, a disabled route or a disabled driver, with a message
   naming which one. A replacement is refused while a trip on the old assignment is still running; end that trip first.
5. **Confirm student visibility.**
   - Return to the administrator overview. The Fleet setup panel should disappear, or show the bus under "visible to
     students" with no bus "without an active assignment".
   - Sign in as a student from the same college and open *Buses*. The bus should appear, with its route.
   - If it does not appear, the overview flags incomplete setup. Verify the current assignment, active route, and enabled driver.

## Common mistakes

- **Enabled bus, no assignment.** Step 4 was skipped. The overview counts it under "without an active assignment".
- **Assignment exists but the route is disabled.** The bus is hidden. Enable the route (step 2).
- **Driver disabled after assignment.** Disabling a driver ends their active assignment and their trips, so the bus
  disappears from the student list until a new assignment is made.
- **A student from another college cannot see the bus.** This is correct. Buses belong to one college.

## What this guide does not do

It does not create buses, routes, drivers or assignments for you, and it does not change any record in the database.
Those are administrator actions, taken by the owner, on authorised equipment and people.
